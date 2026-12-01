import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { CalendarDate, isCalendarDate, todayIn, toCalendarDate } from '../lib/dates';
import { nextReceiptNumber } from '../lib/ids';
import { minorToString } from '../lib/money';
import { recordAudit } from './auditService';
import { getMemberBalance, getScheduleBalance } from './balanceService';
import { getPaymentSettings } from './settingsService';
import { ensureOccurrences, refreshScheduleDueDates, OCCURRENCE_HORIZON_DAYS } from './scheduleService';
import type { PaymentMethod, Prisma } from '@prisma/client';

export interface RecordPaymentInput {
  memberId: string;
  scheduleId?: string | null;
  occurrenceId?: string | null;
  amountMinor: bigint;
  paymentDate?: CalendarDate;
  method: PaymentMethod;
  receiptNumber?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface PaymentDto {
  id: string;
  memberId: string;
  memberName?: string;
  memberNumber?: string;
  scheduleId: string | null;
  occurrenceId: string | null;
  amountMinor: string;
  paymentDate: CalendarDate;
  method: PaymentMethod;
  receiptNumber: string | null;
  notes: string | null;
  recordedBy: string | null;
  createdAt: string;
  duplicate?: boolean;
}

interface AllocatableOccurrence {
  id: string;
  scheduleId: string;
  memberId: string;
  amountMinor: bigint;
  paidMinor: bigint;
  penaltyMinor: bigint;
  waivedMinor: bigint;
  penaltyPaidMinor: bigint;
  status: string;
  dueDate: Date;
}

function principalOutstanding(o: AllocatableOccurrence): bigint {
  const v = o.amountMinor - (o.paidMinor - o.penaltyPaidMinor);
  return v > 0n ? v : 0n;
}

function penaltyOutstanding(o: AllocatableOccurrence): bigint {
  const v = o.penaltyMinor - o.waivedMinor - o.penaltyPaidMinor;
  return v > 0n ? v : 0n;
}

export function toPaymentDto(p: {
  id: string;
  memberId: string;
  scheduleId: string | null;
  occurrenceId: string | null;
  amountMinor: bigint;
  paymentDate: Date;
  method: PaymentMethod;
  receiptNumber: string | null;
  notes: string | null;
  recordedById: string | null;
  createdAt: Date;
  member?: { fullName: string; memberNumber: string };
  duplicate?: boolean;
}): PaymentDto {
  return {
    id: p.id,
    memberId: p.memberId,
    memberName: p.member?.fullName,
    memberNumber: p.member?.memberNumber,
    scheduleId: p.scheduleId,
    occurrenceId: p.occurrenceId,
    amountMinor: minorToString(p.amountMinor),
    paymentDate: toCalendarDate(p.paymentDate),
    method: p.method,
    receiptNumber: p.receiptNumber,
    notes: p.notes,
    recordedBy: p.recordedById,
    createdAt: p.createdAt.toISOString(),
    ...(p.duplicate ? { duplicate: true } : {}),
  };
}

/**
 * Records a payment.
 *
 * Rules enforced here (never trusted from the client):
 *  - amount must be positive
 *  - money is allocated principal-first to the oldest open installments
 *  - partial payments can never mark an installment as paid
 *  - overpayments follow the configured policy (credit / reject)
 *  - an idempotency key can never produce two payments
 */
export async function recordPayment(
  input: RecordPaymentInput,
  ctx: { adminId: string; ip?: string; userAgent?: string; autoSms?: boolean },
): Promise<{ payment: PaymentDto; balance: Awaited<ReturnType<typeof getMemberBalance>> }> {
  if (input.amountMinor <= 0n) throw errors.paymentInvalid('Payment amount must be greater than zero');
  if (!isCalendarDate(input.paymentDate ?? todayIn())) throw errors.validation('Payment date must be YYYY-MM-DD');
  const paymentDate = input.paymentDate ?? todayIn();
  if (paymentDate > todayIn()) throw errors.paymentInvalid('Payment date cannot be in the future');

  // ---- duplicate submission protection ---------------------------------
  if (input.idempotencyKey) {
    const existing = await prisma.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { member: { select: { fullName: true, memberNumber: true } } },
    });
    if (existing) {
      const balance = await getMemberBalance(input.memberId);
      return { payment: { ...toPaymentDto(existing), duplicate: true }, balance };
    }
  }
  if (input.receiptNumber) {
    const clash = await prisma.payment.findUnique({ where: { receiptNumber: input.receiptNumber } });
    if (clash) throw errors.duplicate('That receipt number is already used by another payment');
  }

  return withTransaction((tx) => recordPaymentTx(tx, input, ctx));
}

/** The transactional body of recordPayment (also reused by credit application). */
async function recordPaymentTx(
  tx: Tx,
  input: RecordPaymentInput,
  ctx: { adminId: string; ip?: string; userAgent?: string; autoSms?: boolean },
): Promise<{ payment: PaymentDto; balance: Awaited<ReturnType<typeof getMemberBalance>> }> {
  const paymentDate = input.paymentDate ?? todayIn();
  const policy = await getPaymentSettings();

  // Idempotency re-check inside the transaction (unique index is the backstop).
  if (input.idempotencyKey) {
    const dup = await tx.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { member: { select: { fullName: true, memberNumber: true } } },
    });
    if (dup) return { payment: { ...toPaymentDto(dup), duplicate: true }, balance: await getMemberBalance(input.memberId, tx) };
  }

  const run = async (tx: Tx) => {
    // Serialise concurrent payments for the same member (row lock).
    const memberRows = await tx.$queryRaw<{ id: string; credit_minor: bigint }[]>`
      SELECT id, credit_minor FROM members WHERE id = ${input.memberId}::uuid FOR UPDATE`;
    if (!memberRows.length) throw errors.notFound('Member not found');

    const member = await tx.member.findUniqueOrThrow({ where: { id: input.memberId } });
    if (member.status === 'ARCHIVED') {
      throw errors.conflict('Payments cannot be recorded for an archived member');
    }

    // ---- choose installments to allocate to ----------------------------
    let occurrences: AllocatableOccurrence[];
    if (input.occurrenceId) {
      const occ = await tx.scheduleOccurrence.findUnique({ where: { id: input.occurrenceId } });
      if (!occ) throw errors.notFound('Installment not found');
      if (occ.memberId !== input.memberId) throw errors.validation('Installment belongs to another member');
      if (occ.status === 'CANCELLED' || occ.status === 'WRITTEN_OFF') {
        throw errors.paymentInvalid('That installment is closed and cannot accept payments');
      }
      occurrences = [occ];
    } else {
      const where: Prisma.ScheduleOccurrenceWhereInput = {
        memberId: input.memberId,
        status: { not: 'CANCELLED' },
        ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
      };
      const rows = await tx.scheduleOccurrence.findMany({ where, orderBy: { dueDate: 'asc' } });
      occurrences = rows.filter((o) => principalOutstanding(o) > 0n || penaltyOutstanding(o) > 0n);
      if (input.scheduleId && !occurrences.length) {
        const anyOpen = rows.some((o) => o.status === 'OPEN' || o.status === 'PARTIALLY_PAID');
        if (!anyOpen) throw errors.paymentInvalid('This schedule has no open balance to pay');
      }
    }

    let remaining = input.amountMinor;
    const allocations: Array<{ occurrenceId: string; scheduleId: string; principal: bigint; penalty: bigint }> = [];

    for (const occ of occurrences) {
      if (remaining <= 0n) break;
      const pOut = principalOutstanding(occ);
      const payPrincipal = pOut > 0n ? (remaining < pOut ? remaining : pOut) : 0n;
      remaining -= payPrincipal;
      const penOut = penaltyOutstanding(occ);
      const payPenalty = penOut > 0n && remaining > 0n ? (remaining < penOut ? remaining : penOut) : 0n;
      remaining -= payPenalty;

      if (payPrincipal === 0n && payPenalty === 0n) continue;

      const newPaid = occ.paidMinor + payPrincipal + payPenalty;
      const newPenaltyPaid = occ.penaltyPaidMinor + payPenalty;
      const principalCovered = newPaid - newPenaltyPaid >= occ.amountMinor;
      const status = principalCovered ? 'PAID' : 'PARTIALLY_PAID';

      await tx.scheduleOccurrence.update({
        where: { id: occ.id },
        data: {
          paidMinor: newPaid,
          penaltyPaidMinor: newPenaltyPaid,
          status,
          ...(principalCovered ? { closedAt: new Date() } : {}),
        },
      });
      allocations.push({ occurrenceId: occ.id, scheduleId: occ.scheduleId, principal: payPrincipal, penalty: payPenalty });

      // Fully paid installment: stop its reminder jobs immediately.
      if (principalCovered) {
        await tx.notificationJob.updateMany({
          where: { relatedType: 'occurrence', relatedId: occ.id, status: { in: ['PENDING', 'RUNNING'] } },
          data: { status: 'CANCELLED' },
        });
      }
    }

    if (remaining > 0n) {
      if (policy.overpaymentPolicy === 'reject') {
        throw errors.paymentInvalid(
          'Payment exceeds the outstanding balance. Reduce the amount or enable the credit policy.',
          { excessMinor: remaining.toString() },
        );
      }
      await tx.member.update({
        where: { id: input.memberId },
        data: { creditMinor: { increment: remaining } },
      });
    }

    // ---- payment row + receipt -----------------------------------------
    let receiptNumber = input.receiptNumber ?? null;
    if (!receiptNumber) receiptNumber = await nextReceiptNumber(tx);

    const payment = await tx.payment.create({
      data: {
        memberId: input.memberId,
        scheduleId: input.scheduleId ?? allocations[0]?.scheduleId ?? null,
        occurrenceId: input.occurrenceId ?? allocations[0]?.occurrenceId ?? null,
        amountMinor: input.amountMinor,
        paymentDate: new Date(`${paymentDate}T00:00:00.000Z`),
        method: input.method,
        receiptNumber,
        notes: input.notes?.trim() || null,
        recordedById: ctx.adminId,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      include: { member: { select: { fullName: true, memberNumber: true } } },
    });

    const memberBalance = await getMemberBalance(input.memberId, tx);

    await tx.paymentReceipt.create({
      data: {
        receiptNumber,
        paymentId: payment.id,
        memberId: input.memberId,
        amountMinor: input.amountMinor,
        issuedById: ctx.adminId,
        payload: {
          memberName: member.fullName,
          memberNumber: member.memberNumber,
          paymentDate,
          method: input.method,
          allocations: allocations.map((a) => ({
            occurrenceId: a.occurrenceId,
            principalMinor: a.principal.toString(),
            penaltyMinor: a.penalty.toString(),
          })),
          creditMinor: remaining > 0n ? remaining.toString() : '0',
          outstandingAfter: memberBalance.totalOutstanding.toString(),
        } as never,
      },
    });

    // ---- schedule bookkeeping ------------------------------------------
    const scheduleIds = new Set<string>();
    for (const a of allocations) {
      const occ = await tx.scheduleOccurrence.findUniqueOrThrow({ where: { id: a.occurrenceId } });
      scheduleIds.add(occ.scheduleId);
    }
    if (input.scheduleId) scheduleIds.add(input.scheduleId);

    for (const scheduleId of scheduleIds) {
      await refreshScheduleDueDates(tx, scheduleId);
      const balance = await getScheduleBalance(scheduleId, tx);
      const schedule = await tx.paymentSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
      const openCount = balance?.openCount ?? 0n;
      if (openCount === 0n && schedule.status === 'ACTIVE') {
        if (schedule.recurrenceType === 'ONE_TIME') {
          await tx.paymentSchedule.update({ where: { id: scheduleId }, data: { status: 'COMPLETED', completedAt: new Date(), nextDueDate: null } });
        } else {
          await ensureOccurrences(scheduleId, OCCURRENCE_HORIZON_DAYS, tx);
        }
      } else if (schedule.status === 'ACTIVE') {
        await ensureOccurrences(scheduleId, OCCURRENCE_HORIZON_DAYS, tx);
      }
    }

    await recordAudit({
      adminId: ctx.adminId,
      action: 'PAYMENT_RECORDED',
      entityType: 'payment',
      entityId: payment.id,
      after: {
        memberId: input.memberId,
        amountMinor: input.amountMinor.toString(),
        paymentDate,
        method: input.method,
        receiptNumber,
        allocations: allocations.map((a) => ({
          occurrenceId: a.occurrenceId,
          principalMinor: a.principal.toString(),
          penaltyMinor: a.penalty.toString(),
        })),
        creditMinor: remaining > 0n ? remaining.toString() : '0',
        outstandingAfter: memberBalance.totalOutstanding.toString(),
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });

    return { payment, balance: memberBalance };
  };

  const result = await run(tx);
  return { payment: toPaymentDto(result.payment), balance: result.balance };
}

/**
 * Applies part (or all) of a member's credit balance to their open charges.
 * The credit use is recorded as a real ledger row so balances always reconcile.
 */
export async function applyMemberCredit(
  input: { memberId: string; amountMinor?: bigint; idempotencyKey?: string | null },
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<{ payment: PaymentDto; balance: Awaited<ReturnType<typeof getMemberBalance>> }> {
  const balance = await getMemberBalance(input.memberId);
  if (balance.creditMinor <= 0n) throw errors.paymentInvalid('This member has no available credit balance');
  const amount = input.amountMinor ?? balance.creditMinor;
  if (amount <= 0n) throw errors.paymentInvalid('Credit amount must be greater than zero');
  if (amount > balance.creditMinor) {
    throw errors.paymentInvalid(`Credit amount exceeds the available balance (${balance.creditMinor.toString()} minor units)`);
  }

  const result = await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; credit_minor: bigint }[]>`
      SELECT id, credit_minor FROM members WHERE id = ${input.memberId}::uuid FOR UPDATE`;
    if (!rows.length) throw errors.notFound('Member not found');
    if (rows[0].credit_minor < amount) throw errors.paymentInvalid('Credit balance changed, please retry');

    await tx.member.update({ where: { id: input.memberId }, data: { creditMinor: { decrement: amount } } });

    // Re-use the normal allocation path inside this transaction.
    const payment = await recordPaymentTx(
      tx,
      {
        memberId: input.memberId,
        amountMinor: amount,
        method: 'OTHER',
        notes: 'Credit balance applied',
        idempotencyKey: input.idempotencyKey ?? `credit:${input.memberId}:${Date.now()}`,
      },
      { ...ctx, autoSms: false },
    );
    return payment;
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'MEMBER_CREDIT_APPLIED',
    entityType: 'member',
    entityId: input.memberId,
    after: { amountMinor: amount.toString() },
    ip: ctx.ip,
  });
  return result;
}

export async function getPayment(id: string): Promise<PaymentDto> {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  if (!payment) throw errors.notFound('Payment not found');
  return toPaymentDto(payment);
}

export async function listPayments(query: {
  memberId?: string;
  scheduleId?: string;
  method?: PaymentMethod;
  from?: CalendarDate;
  to?: CalendarDate;
  page?: number;
  pageSize?: number;
}): Promise<{ items: PaymentDto[]; page: number; pageSize: number; total: number; totalPages: number; sumMinor: string }> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 25));
  const where: Prisma.PaymentWhereInput = {};
  if (query.memberId) where.memberId = query.memberId;
  if (query.scheduleId) where.scheduleId = query.scheduleId;
  if (query.method) where.method = query.method;
  if (query.from || query.to) {
    where.paymentDate = {
      ...(query.from ? { gte: new Date(`${query.from}T00:00:00.000Z`) } : {}),
      ...(query.to ? { lte: new Date(`${query.to}T00:00:00.000Z`) } : {}),
    };
  }

  const [total, rows, sums] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      include: { member: { select: { fullName: true, memberNumber: true } } },
      orderBy: { paymentDate: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.payment.aggregate({ _sum: { amountMinor: true }, where }),
  ]);

  return {
    items: rows.map(toPaymentDto),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    sumMinor: (sums._sum.amountMinor ?? 0n).toString(),
  };
}

/** Payment history for one member (used by the member profile screen). */
export async function getMemberPaymentHistory(memberId: string, limit = 100): Promise<PaymentDto[]> {
  const rows = await prisma.payment.findMany({
    where: { memberId },
    orderBy: { paymentDate: 'desc' },
    take: limit,
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  return rows.map(toPaymentDto);
}
