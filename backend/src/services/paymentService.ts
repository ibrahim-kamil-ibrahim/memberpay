import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { logger } from '../lib/logger';
import { CalendarDate, isCalendarDate, todayIn, toCalendarDate } from '../lib/dates';
import { nextReceiptNumber } from '../lib/ids';
import { minorToString } from '../lib/money';
import { recordAudit } from './auditService';
import { getMemberBalance, getScheduleBalance } from './balanceService';
import { getPaymentSettings } from './settingsService';
import { moneyVar, queueAutomaticSms } from './smsService';
import { ensureOccurrences, refreshScheduleDueDates, OCCURRENCE_HORIZON_DAYS } from './scheduleService';
import type { PaymentMethod, PaymentType, Prisma } from '@prisma/client';

/** How the payment amount is spread across installments. */
export type AllocationMode = 'OLDEST' | 'MANUAL' | 'CREDIT';

export interface RecordPaymentInput {
  memberId: string;
  scheduleId?: string | null;
  occurrenceId?: string | null;
  amountMinor: bigint;
  paymentDate?: CalendarDate;
  method: PaymentMethod;
  methodCustom?: string | null; // display name when method = OTHER
  transactionReference?: string | null;
  allocationMode?: AllocationMode;
  occurrenceIds?: string[]; // MANUAL mode targets
  receiptNumber?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface PaymentAllocationDto {
  occurrenceId: string;
  principalMinor: string;
  penaltyMinor: string;
  amountMinor: string;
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
  methodCustom: string | null;
  transactionReference: string | null;
  type: PaymentType | null;
  receiptNumber: string | null;
  notes: string | null;
  recordedBy: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
  duplicate?: boolean;
  allocations?: PaymentAllocationDto[];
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
  methodCustom?: string | null;
  transactionReference?: string | null;
  type?: PaymentType | null;
  receiptNumber: string | null;
  notes: string | null;
  recordedById: string | null;
  reversedAt?: Date | null;
  reversalReason?: string | null;
  createdAt: Date;
  member?: { fullName: string; memberNumber: string };
  duplicate?: boolean;
  allocations?: Array<{ occurrenceId: string; principalMinor: bigint; penaltyMinor: bigint; amountMinor: bigint }>;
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
    methodCustom: p.methodCustom ?? null,
    transactionReference: p.transactionReference ?? null,
    type: p.type ?? null,
    receiptNumber: p.receiptNumber,
    notes: p.notes,
    recordedBy: p.recordedById,
    reversedAt: p.reversedAt ? p.reversedAt.toISOString() : null,
    reversalReason: p.reversalReason ?? null,
    createdAt: p.createdAt.toISOString(),
    ...(p.duplicate ? { duplicate: true } : {}),
    ...(p.allocations
      ? {
          allocations: p.allocations.map((a) => ({
            occurrenceId: a.occurrenceId,
            principalMinor: minorToString(a.principalMinor),
            penaltyMinor: minorToString(a.penaltyMinor),
            amountMinor: minorToString(a.amountMinor),
          })),
        }
      : {}),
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

  // Duplicate submission protection ---------------------------------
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

  const result = await withTransaction((tx) => recordPaymentTx(tx, input, ctx));

  // Confirmation SMS is enqueued only AFTER the payment has committed — a
  // rolled-back payment must never message the member. The idempotency key
  // is derived from the payment id, so a retry cannot send twice.
  if (ctx.autoSms) {
    try {
      const isAdvance = result.payment.type === 'ADVANCE' || result.payment.type === 'OVERPAYMENT';
      await queueAutomaticSms({
        memberId: input.memberId,
        messageType: isAdvance ? 'ADVANCE_CONFIRMATION' : 'PAYMENT_CONFIRMATION',
        vars: {
          member_name: result.payment.memberName ?? '',
          amount: moneyVar(BigInt(result.payment.amountMinor)),
          receipt_number: result.payment.receiptNumber ?? '',
          outstanding_amount: moneyVar(result.balance.totalOutstanding),
          credit_amount: moneyVar(result.creditMinor),
          payment_date: result.payment.paymentDate,
        },
        idempotencyKey: `auto:${isAdvance ? 'ADVANCE_CONFIRMATION' : 'PAYMENT_CONFIRMATION'}:${result.payment.id}`,
      });
    } catch (err) {
      // The payment itself succeeded; a missing template or disabled
      // reminder setting must not turn into a failed payment response.
      logger.warn(
        { paymentId: result.payment.id, err },
        'payment confirmation SMS could not be enqueued',
      );
    }
  }

  return result;
}

/**
 * Spreads `amount` across the given installments: principal first, then
 * penalties, oldest installment first. Never marks an installment PAID unless
 * its principal is fully covered, and cancels its pending reminder jobs when
 * it is. Shared by recordPayment and applyMemberCredit so both paths behave
 * identically.
 *
 * Mutates each occurrence row in place so later outstanding calculations in
 * the same transaction see the updated figures.
 */
async function allocateToOccurrences(
  tx: Tx,
  occurrences: AllocatableOccurrence[],
  amount: bigint,
): Promise<{
  allocations: Array<{ occurrenceId: string; scheduleId: string; principal: bigint; penalty: bigint }>;
  remaining: bigint;
}> {
  let remaining = amount;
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
    occ.paidMinor = newPaid;
    occ.penaltyPaidMinor = newPenaltyPaid;
    occ.status = status;
    allocations.push({ occurrenceId: occ.id, scheduleId: occ.scheduleId, principal: payPrincipal, penalty: payPenalty });

    // Fully paid installment: stop its reminder jobs immediately.
    if (principalCovered) {
      await tx.notificationJob.updateMany({
        where: { relatedType: 'occurrence', relatedId: occ.id, status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'CANCELLED' },
      });
    }
  }
  return { allocations, remaining };
}

/** Resolves which installments a payment may be allocated to (never trusts the client). */
async function resolveAllocationScope(
  tx: Tx,
  input: RecordPaymentInput,
  mode: AllocationMode,
): Promise<AllocatableOccurrence[]> {
  if (mode === 'CREDIT') return [];

  if (mode === 'MANUAL') {
    const ids = [...new Set(input.occurrenceIds ?? [])];
    if (!ids.length) throw errors.validation('Manual allocation requires at least one installment (occurrenceIds)');
    const rows = await tx.scheduleOccurrence.findMany({ where: { id: { in: ids } }, orderBy: { dueDate: 'asc' } });
    if (rows.length !== ids.length) throw errors.notFound('One or more selected installments were not found');
    for (const row of rows) {
      if (row.memberId !== input.memberId) throw errors.validation('A selected installment belongs to another member');
      if (row.status === 'CANCELLED' || row.status === 'WRITTEN_OFF') {
        throw errors.paymentInvalid('A selected installment is closed and cannot accept payments');
      }
    }
    return rows;
  }

  // OLDEST — default: explicit single target, or everything open (optionally
  // scoped to one schedule), oldest first.
  if (input.occurrenceId) {
    const occ = await tx.scheduleOccurrence.findUnique({ where: { id: input.occurrenceId } });
    if (!occ) throw errors.notFound('Installment not found');
    if (occ.memberId !== input.memberId) throw errors.validation('Installment belongs to another member');
    if (occ.status === 'CANCELLED' || occ.status === 'WRITTEN_OFF') {
      throw errors.paymentInvalid('That installment is closed and cannot accept payments');
    }
    return [occ];
  }
  const where: Prisma.ScheduleOccurrenceWhereInput = {
    memberId: input.memberId,
    status: { not: 'CANCELLED' },
    ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
  };
  const rows = await tx.scheduleOccurrence.findMany({ where, orderBy: { dueDate: 'asc' } });
  const open = rows.filter((o) => principalOutstanding(o) > 0n || penaltyOutstanding(o) > 0n);
  if (input.scheduleId && !open.length) {
    const anyOpen = rows.some((o) => o.status === 'OPEN' || o.status === 'PARTIALLY_PAID');
    if (!anyOpen) throw errors.paymentInvalid('This schedule has no open balance to pay');
  }
  return open;
}

/** The transactional body of recordPayment. */
async function recordPaymentTx(
  tx: Tx,
  input: RecordPaymentInput,
  ctx: { adminId: string; ip?: string; userAgent?: string; autoSms?: boolean },
): Promise<{ payment: PaymentDto; balance: Awaited<ReturnType<typeof getMemberBalance>>; creditMinor: bigint }> {
  const paymentDate = input.paymentDate ?? todayIn();
  const policy = await getPaymentSettings();

  // Idempotency re-check inside the transaction (unique index is the backstop).
  if (input.idempotencyKey) {
    const dup = await tx.payment.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { member: { select: { fullName: true, memberNumber: true } } },
    });
    if (dup) {
      const balance = await getMemberBalance(input.memberId, tx);
      return { payment: { ...toPaymentDto(dup), duplicate: true }, balance, creditMinor: 0n };
    }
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
    const mode: AllocationMode =
      input.allocationMode ?? (input.occurrenceIds?.length ? 'MANUAL' : 'OLDEST');
    const occurrences = await resolveAllocationScope(tx, input, mode);

    // What was owed in this scope BEFORE the payment (drives the payment type).
    const dueBefore = occurrences.reduce(
      (acc, o) => acc + principalOutstanding(o) + penaltyOutstanding(o),
      0n,
    );

    const { allocations, remaining } = await allocateToOccurrences(tx, occurrences, input.amountMinor);

    // Unallocated excess becomes member credit — but only when the configured
    // policy allows it (an explicit CREDIT allocation is always allowed).
    if (remaining > 0n && mode !== 'CREDIT' && policy.overpaymentPolicy === 'reject') {
      throw errors.paymentInvalid(
        'Payment exceeds the outstanding balance. Reduce the amount or enable the credit policy.',
        { excessMinor: remaining.toString() },
      );
    }

    // ---- payment type (server-computed, never trusted from the client) --
    let type: PaymentType;
    if (mode === 'CREDIT' || allocations.length === 0) {
      type = 'ADVANCE'; // nothing due in scope — the money is held as credit
    } else if (remaining > 0n) {
      type = 'OVERPAYMENT'; // everything due was covered and excess was credited
    } else if (dueBefore > 0n && input.amountMinor >= dueBefore) {
      type = 'FULL';
    } else {
      type = 'PARTIAL';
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
        methodCustom: input.method === 'OTHER' ? input.methodCustom?.trim() || null : null,
        transactionReference: input.transactionReference?.trim() || null,
        type,
        receiptNumber,
        notes: input.notes?.trim() || null,
        recordedById: ctx.adminId,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      include: { member: { select: { fullName: true, memberNumber: true } } },
    });

    // ---- persist the allocation split (reports + precise reversal) ------
    for (const a of allocations) {
      await tx.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          occurrenceId: a.occurrenceId,
          amountMinor: a.principal + a.penalty,
          principalMinor: a.principal,
          penaltyMinor: a.penalty,
        },
      });
    }

    // ---- unallocated excess → member credit + append-only ledger entry --
    if (remaining > 0n) {
      const creditBefore = memberRows[0].credit_minor; // row is locked; nobody else can have changed it
      await tx.member.update({
        where: { id: input.memberId },
        data: { creditMinor: { increment: remaining } },
      });
      await tx.creditLedger.create({
        data: {
          memberId: input.memberId,
          type: 'RECEIVED',
          amountMinor: remaining,
          balanceAfterMinor: creditBefore + remaining,
          paymentId: payment.id,
          note: type === 'ADVANCE' ? 'Advance payment held as credit' : `Overpayment from receipt ${receiptNumber}`,
          createdById: ctx.adminId,
        },
      });
    }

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
          methodCustom: input.method === 'OTHER' ? input.methodCustom ?? null : null,
          transactionReference: input.transactionReference ?? null,
          type,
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
        methodCustom: input.method === 'OTHER' ? input.methodCustom ?? null : null,
        transactionReference: input.transactionReference ?? null,
        type,
        allocationMode: mode,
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

    return { payment, balance: memberBalance, creditMinor: remaining };
  };

  const result = await run(tx);
  return { payment: toPaymentDto(result.payment), balance: result.balance, creditMinor: result.creditMinor };
}

/**
 * Applies part (or all) of a member's credit balance to their open charges —
 * directly: installment updates + append-only credit-ledger rows in ONE
 * transaction. Creates NO Payment row (money already counted as cash must
 * never be counted twice), and only the applied portion leaves the balance:
 * credit with nothing to cover simply stays as credit.
 */
export async function applyMemberCredit(
  input: { memberId: string; amountMinor?: bigint },
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<{
  appliedMinor: string;
  occurrenceCount: number;
  creditAfterMinor: string;
  stayedAsCreditMinor: string;
  allocations: Array<{ occurrenceId: string; amountMinor: string }>;
  balance: Awaited<ReturnType<typeof getMemberBalance>>;
}> {
  const result = await withTransaction(async (tx) => {
    // Serialise against concurrent payments / credit usage (row lock).
    const rows = await tx.$queryRaw<{ id: string; credit_minor: bigint }[]>`
      SELECT id, credit_minor FROM members WHERE id = ${input.memberId}::uuid FOR UPDATE`;
    if (!rows.length) throw errors.notFound('Member not found');
    const creditAvailable = rows[0].credit_minor;
    if (creditAvailable <= 0n) throw errors.paymentInvalid('This member has no available credit balance');
    const amount = input.amountMinor ?? creditAvailable;
    if (amount <= 0n) throw errors.paymentInvalid('Credit amount must be greater than zero');
    if (amount > creditAvailable) {
      throw errors.paymentInvalid('Credit amount exceeds the available balance');
    }

    const member = await tx.member.findUniqueOrThrow({ where: { id: input.memberId } });
    if (member.status === 'ARCHIVED') {
      throw errors.conflict('Credit cannot be applied for an archived member');
    }

    // Oldest open charges first — the same ordering a cash payment would use.
    const open = await tx.scheduleOccurrence.findMany({
      where: { memberId: input.memberId, status: { not: 'CANCELLED' } },
      orderBy: { dueDate: 'asc' },
    });
    const allocatable = open.filter((o) => principalOutstanding(o) > 0n || penaltyOutstanding(o) > 0n);

    const { allocations, remaining } = await allocateToOccurrences(tx, allocatable, amount);
    const applied = amount - remaining;
    if (applied === 0n) throw errors.paymentInvalid('This member has no open charges to apply credit against');

    // Only the applied portion leaves the credit balance; the rest stays.
    await tx.member.update({ where: { id: input.memberId }, data: { creditMinor: { decrement: applied } } });

    // Append-only ledger: one row per settled installment, running balance.
    let balanceAfter = creditAvailable;
    for (const a of allocations) {
      const appliedToOcc = a.principal + a.penalty;
      balanceAfter -= appliedToOcc;
      await tx.creditLedger.create({
        data: {
          memberId: input.memberId,
          type: 'ALLOCATED',
          amountMinor: appliedToOcc,
          balanceAfterMinor: balanceAfter,
          occurrenceId: a.occurrenceId,
          note: 'Credit applied to installment',
          createdById: ctx.adminId,
        },
      });
    }

    // Schedule bookkeeping (identical to a recorded payment).
    const scheduleIds = [...new Set(allocations.map((a) => a.scheduleId))];
    for (const scheduleId of scheduleIds) {
      await refreshScheduleDueDates(tx, scheduleId);
      const schedBalance = await getScheduleBalance(scheduleId, tx);
      const schedule = await tx.paymentSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
      const openCount = schedBalance?.openCount ?? 0n;
      if (openCount === 0n && schedule.status === 'ACTIVE') {
        if (schedule.recurrenceType === 'ONE_TIME') {
          await tx.paymentSchedule.update({
            where: { id: scheduleId },
            data: { status: 'COMPLETED', completedAt: new Date(), nextDueDate: null },
          });
        } else {
          await ensureOccurrences(scheduleId, OCCURRENCE_HORIZON_DAYS, tx);
        }
      } else if (schedule.status === 'ACTIVE') {
        await ensureOccurrences(scheduleId, OCCURRENCE_HORIZON_DAYS, tx);
      }
    }

    const balance = await getMemberBalance(input.memberId, tx);
    return { applied, allocations, creditAfter: balance.creditMinor, stayedAsCredit: remaining, balance };
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'MEMBER_CREDIT_APPLIED',
    entityType: 'member',
    entityId: input.memberId,
    after: {
      appliedMinor: result.applied.toString(),
      occurrenceCount: result.allocations.length,
      creditAfterMinor: result.creditAfter.toString(),
      stayedAsCreditMinor: result.stayedAsCredit.toString(),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return {
    appliedMinor: minorToString(result.applied),
    occurrenceCount: result.allocations.length,
    creditAfterMinor: minorToString(result.creditAfter),
    stayedAsCreditMinor: minorToString(result.stayedAsCredit),
    allocations: result.allocations.map((a) => ({
      occurrenceId: a.occurrenceId,
      amountMinor: minorToString(a.principal + a.penalty),
    })),
    balance: result.balance,
  };
}

// ---------------------------------------------------------------------------
// Reversal — corrections are append-only: the payment row is never deleted
// ---------------------------------------------------------------------------

export interface ReversalResult {
  payment: PaymentDto;
  reversedAllocations: number;
  reopenedOccurrences: number;
  refundedMinor: string;
  /** Credit created by this payment that had already been spent — stays spent (clamp at zero). */
  notRefundedMinor: string;
  balance: Awaited<ReturnType<typeof getMemberBalance>>;
}

export async function reversePayment(
  id: string,
  input: { reason: string },
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ReversalResult> {
  if (!input.reason?.trim()) throw errors.validation('A reason is required to reverse a payment');

  const payment = await prisma.payment.findUnique({ where: { id } });
  if (!payment) throw errors.notFound('Payment not found');
  if (payment.reversedAt) {
    // Idempotent: already reversed — return current state, no second audit.
    const balance = await getMemberBalance(payment.memberId);
    return {
      payment: toPaymentDto(payment),
      reversedAllocations: 0,
      reopenedOccurrences: 0,
      refundedMinor: '0',
      notRefundedMinor: '0',
      balance,
    };
  }

  const reason = input.reason.trim();
  const result = await withTransaction(async (tx) => {
    const memberRows = await tx.$queryRaw<{ id: string; credit_minor: bigint }[]>`
      SELECT id, credit_minor FROM members WHERE id = ${payment.memberId}::uuid FOR UPDATE`;
    if (!memberRows.length) throw errors.notFound('Member not found');
    const creditAvailable = memberRows[0].credit_minor;

    const allocations = await tx.paymentAllocation.findMany({
      where: { paymentId: id, reversedAt: null },
      include: { occurrence: true },
    });
    const received = await tx.creditLedger.findFirst({ where: { paymentId: id, type: 'RECEIVED' } });

    if (!allocations.length && !received) {
      // Recorded before allocation tracking: we cannot know what this payment
      // touched, so we refuse rather than guess with the member's money.
      throw errors.paymentInvalid(
        'This payment has no allocation or credit records (it predates allocation tracking) and cannot be reversed automatically. Correct the installments manually.',
      );
    }

    // ---- undo the allocations (exact principal/penalty split) -----------
    let reopened = 0;
    for (const a of allocations) {
      const occ = a.occurrence;
      const newPenaltyPaid = occ.penaltyPaidMinor - a.penaltyMinor;
      const newPaid = occ.paidMinor - a.amountMinor;
      if (newPaid < 0n || newPenaltyPaid < 0n) {
        throw errors.financial('Reversal would overdraw an installment — data inconsistency, aborting');
      }
      const principalCovered = newPaid - newPenaltyPaid >= occ.amountMinor;
      const status = principalCovered ? 'PAID' : newPaid > 0n ? 'PARTIALLY_PAID' : 'OPEN';
      const wasPaid = occ.status === 'PAID';
      await tx.scheduleOccurrence.update({
        where: { id: occ.id },
        data: {
          paidMinor: newPaid,
          penaltyPaidMinor: newPenaltyPaid,
          status,
          ...(principalCovered ? {} : { closedAt: null }),
        },
      });
      if (wasPaid && !principalCovered) reopened += 1;
      await tx.paymentAllocation.update({ where: { id: a.id }, data: { reversedAt: new Date() } });
    }

    // ---- refund the credit this payment created (clamp at zero) ---------
    let refunded = 0n;
    if (received) {
      const refund = received.amountMinor < creditAvailable ? received.amountMinor : creditAvailable;
      if (refund > 0n) {
        await tx.member.update({ where: { id: payment.memberId }, data: { creditMinor: { decrement: refund } } });
        await tx.creditLedger.create({
          data: {
            memberId: payment.memberId,
            type: 'REFUNDED',
            amountMinor: refund,
            balanceAfterMinor: creditAvailable - refund,
            paymentId: id,
            note: `Reversal refund: ${reason}`,
            createdById: ctx.adminId,
          },
        });
        refunded = refund;
      }
    }
    const notRefunded = (received?.amountMinor ?? 0n) - refunded;

    await tx.payment.update({
      where: { id },
      data: { reversedAt: new Date(), reversalReason: reason, reversedById: ctx.adminId },
    });

    const balance = await getMemberBalance(payment.memberId, tx);
    return { allocations: allocations.length, reopened, refunded, notRefunded, balance };
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'PAYMENT_REVERSED',
    entityType: 'payment',
    entityId: id,
    before: {
      amountMinor: payment.amountMinor.toString(),
      receiptNumber: payment.receiptNumber,
      type: payment.type,
      method: payment.method,
    },
    after: {
      reason,
      reversedAllocations: result.allocations,
      reopenedOccurrences: result.reopened,
      refundedMinor: result.refunded.toString(),
      notRefundedMinor: result.notRefunded.toString(),
      outstandingAfter: result.balance.totalOutstanding.toString(),
      creditAfterMinor: result.balance.creditMinor.toString(),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const fresh = await getPayment(id);
  return {
    payment: fresh,
    reversedAllocations: result.allocations,
    reopenedOccurrences: result.reopened,
    refundedMinor: minorToString(result.refunded),
    notRefundedMinor: minorToString(result.notRefunded),
    balance: result.balance,
  };
}

export async function getPayment(id: string): Promise<PaymentDto> {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      member: { select: { fullName: true, memberNumber: true } },
      allocations: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!payment) throw errors.notFound('Payment not found');
  return toPaymentDto(payment);
}

export async function listPayments(query: {
  memberId?: string;
  scheduleId?: string;
  method?: PaymentMethod;
  type?: PaymentType;
  reversed?: boolean; // true = only reversed, false = only active, undefined = all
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
  if (query.type) where.type = query.type;
  if (query.reversed === true) where.reversedAt = { not: null };
  if (query.reversed === false) where.reversedAt = null;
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
