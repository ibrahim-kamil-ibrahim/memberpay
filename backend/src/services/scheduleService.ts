import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import {
  addDays,
  addMonths,
  CalendarDate,
  compareDates,
  dayOfMonth,
  diffDays,
  endOfMonth,
  isCalendarDate,
  startOfMonth,
  toCalendarDate,
  todayIn,
  weekdayOf,
} from '../lib/dates';
import { recordAudit } from './auditService';
import { getScheduleBalance } from './balanceService';
import type { RecurrenceType, ScheduleStatus, Prisma } from '@prisma/client';

export const OCCURRENCE_HORIZON_DAYS = 200;

export interface CustomRecurrence {
  interval?: number;
  unit?: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  daysOfMonth?: number[];
  weekdays?: number[];
  dates?: CalendarDate[]; // EXPLICIT_DATES
}

export interface CreateScheduleInput {
  memberId: string;
  amountMinor?: bigint;
  startDate: CalendarDate;
  recurrenceType: RecurrenceType;
  intervalMonths?: number;
  customRecurrence?: CustomRecurrence | null;
  gracePeriodDays?: number;
  endDate?: CalendarDate | null;
  notes?: string | null;
  /** Per-schedule penalty rule override; null/omitted = use the global rule. */
  penaltyRuleId?: string | null;
}

export interface UpdateScheduleInput {
  amountMinor?: bigint;
  startDate?: CalendarDate;
  dueDate?: CalendarDate;
  gracePeriodDays?: number;
  endDate?: CalendarDate | null;
  notes?: string | null;
  customRecurrence?: CustomRecurrence | null;
  /** Move future occurrences to the new due day (default true for dueDate changes). */
  applyToFutureOccurrences?: boolean;
  /** Assign (id) or clear (null) the per-schedule penalty rule. */
  penaltyRuleId?: string | null;
}

export interface ScheduleDto {
  id: string;
  memberId: string;
  memberName?: string;
  memberNumber?: string;
  amountMinor: string;
  startDate: CalendarDate;
  dueDate: CalendarDate;
  nextDueDate: CalendarDate | null;
  recurrenceType: RecurrenceType;
  intervalMonths: number;
  customRecurrence: CustomRecurrence | null;
  gracePeriodDays: number;
  status: ScheduleStatus;
  endDate: CalendarDate | null;
  notes: string | null;
  penaltyRuleId: string | null;
  createdAt: string;
  updatedAt: string;
  balance?: {
    openCount: number;
    principalOutstanding: string;
    penaltyOutstanding: string;
    penaltyApplied: string;
    penaltyWaived: string;
    paid: string;
    expected: string;
    overdueCount: number;
    overduePrincipal: string;
    totalOutstanding: string;
    dueDate: CalendarDate;
    nextDueDate: CalendarDate | null;
  };
}

// ---------------------------------------------------------------------------
// Recurrence maths (pure functions — unit tested directly)
// ---------------------------------------------------------------------------

export function parseCustom(value: unknown): CustomRecurrence | null {
  if (!value) return null;
  try {
    const obj = typeof value === 'string' ? JSON.parse(value) : value;
    return obj as CustomRecurrence;
  } catch {
    return null;
  }
}

export function customNext(current: CalendarDate, cfg: CustomRecurrence): CalendarDate | null {
  const interval = Math.max(1, Math.floor(cfg.interval ?? 1));
  switch (cfg.unit) {
    case 'DAY':
      return addDays(current, interval);
    case 'WEEK': {
      if (cfg.weekdays?.length) {
        for (let i = 1; i <= 7 * interval + 7; i++) {
          const d = addDays(current, i);
          if (cfg.weekdays.includes(weekdayOf(d)) && Math.floor(diffDays(current, d) / 7) % interval === 0) return d;
        }
        return null;
      }
      return addDays(current, 7 * interval);
    }
    case 'MONTH': {
      if (cfg.daysOfMonth?.length) {
        const days = [...cfg.daysOfMonth].sort((a, b) => a - b);
        for (let step = 1; step <= 24 * interval; step++) {
          const baseMonth = addMonths(startOfMonth(current), step * interval);
          const last = Number(endOfMonth(baseMonth).slice(8, 10));
          for (const day of days) {
            if (day < 1 || day > last) continue;
            const candidate = `${baseMonth.slice(0, 7)}-${String(day).padStart(2, '0')}`;
            if (compareDates(candidate, current) > 0) return candidate;
          }
        }
        return null;
      }
      return addMonths(current, interval);
    }
    case 'YEAR':
      return addMonths(current, 12 * interval);
    default:
      return addDays(current, interval);
  }
}

export function nextOccurrenceDate(
  current: CalendarDate,
  recurrenceType: RecurrenceType,
  custom: CustomRecurrence | null,
  intervalMonths = 1,
): CalendarDate | null {
  switch (recurrenceType) {
    case 'ONE_TIME':
      return null;
    case 'DAILY':
      return addDays(current, 1);
    case 'WEEKLY':
      return addDays(current, 7);
    case 'MONTHLY':
      return addMonths(current, Math.max(1, intervalMonths));
    case 'CUSTOM':
      if (!custom) return null;
      return customNext(current, custom);
    case 'EXPLICIT_DATES': {
      const dates = (custom?.dates ?? []).slice().sort();
      const idx = dates.findIndex((d) => compareDates(d, current) > 0);
      return idx === -1 ? null : dates[idx];
    }
    default:
      return null;
  }
}

export function firstOccurrenceDate(input: {
  startDate: CalendarDate;
  recurrenceType: RecurrenceType;
  custom: CustomRecurrence | null;
}): CalendarDate {
  if (input.recurrenceType === 'EXPLICIT_DATES') {
    const dates = (input.custom?.dates ?? []).slice().sort();
    if (!dates.length) throw errors.validation('At least one explicit due date is required');
    return dates[0];
  }
  return input.startDate;
}

// ---------------------------------------------------------------------------
// Occurrence generation
// ---------------------------------------------------------------------------

async function insertOccurrence(
  tx: Tx,
  schedule: {
    id: string;
    memberId: string;
    amountMinor: bigint;
    startDate: Date;
    endDate: Date | null;
    recurrenceType: RecurrenceType;
    customRecurrence: unknown;
    sequenceCounter: number;
  },
  dueDate: CalendarDate,
): Promise<{ id: string; sequence: number } | null> {
  const exists = await tx.scheduleOccurrence.findUnique({
    where: { scheduleId_dueDate: { scheduleId: schedule.id, dueDate: new Date(`${dueDate}T00:00:00.000Z`) } },
    select: { id: true },
  });
  if (exists) return null;
  if (schedule.endDate && compareDates(dueDate, toCalendarDate(schedule.endDate)) > 0) return null;

  const updatedSched = await tx.paymentSchedule.update({
    where: { id: schedule.id },
    data: { sequenceCounter: { increment: 1 } },
    select: { sequenceCounter: true },
  });
  const sequence = updatedSched.sequenceCounter;
  schedule.sequenceCounter = sequence;
  const occurrence = await tx.scheduleOccurrence.create({
    data: {
      scheduleId: schedule.id,
      memberId: schedule.memberId,
      sequence,
      dueDate: new Date(`${dueDate}T00:00:00.000Z`),
      amountMinor: schedule.amountMinor,
      status: 'OPEN',
    },
    select: { id: true, sequence: true },
  });
  return occurrence;
}

/**
 * Makes sure the schedule has occurrences generated up to the horizon.
 * Idempotent: running it twice never creates duplicate rows (unique index on
 * (schedule_id, due_date) is the hard guarantee).
 */
export async function ensureOccurrences(
  scheduleId: string,
  horizonDays = OCCURRENCE_HORIZON_DAYS,
  tx?: Tx,
): Promise<{ created: number }> {
  const run = async (client: Tx): Promise<{ created: number }> => {
    const schedule = await client.paymentSchedule.findUnique({ where: { id: scheduleId } });
    if (!schedule || schedule.status !== 'ACTIVE') return { created: 0 };
    if (schedule.recurrenceType === 'ONE_TIME') return { created: 0 };

    const custom = parseCustom(schedule.customRecurrence);
    const horizon = addDays(todayIn(), horizonDays);
    let created = 0;

    const last = await client.scheduleOccurrence.findFirst({
      where: { scheduleId },
      orderBy: { dueDate: 'desc' },
    });
    let cursor = last ? toCalendarDate(last.dueDate) : firstOccurrenceDate({
      startDate: toCalendarDate(schedule.startDate),
      recurrenceType: schedule.recurrenceType,
      custom,
    });

    if (!last) {
      const inserted = await insertOccurrence(client, schedule, cursor);
      if (inserted) created += 1;
    }

    let guard = 0;
    while (guard < 1000) {
      guard += 1;
      if (compareDates(cursor, horizon) > 0) break;
      const next = nextOccurrenceDate(cursor, schedule.recurrenceType, custom, schedule.intervalMonths);
      if (!next) break;
      if (schedule.endDate && compareDates(next, toCalendarDate(schedule.endDate)) > 0) break;
      const inserted = await insertOccurrence(client, schedule, next);
      if (!inserted && compareDates(next, cursor) <= 0) break; // safety against infinite loops
      if (inserted) created += 1;
      cursor = next;
      if (created > 400) break;
    }

    await refreshScheduleDueDates(client, schedule.id);
    return { created };
  };

  if (tx) return run(tx);
  return withTransaction(run);
}

/** Recomputes dueDate / nextDueDate from the earliest open occurrences. */
export async function refreshScheduleDueDates(tx: Tx, scheduleId: string): Promise<void> {
  const open = await tx.scheduleOccurrence.findMany({
    where: { scheduleId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
    orderBy: { dueDate: 'asc' },
    take: 2,
    select: { dueDate: true },
  });
  if (!open.length) {
    await tx.paymentSchedule.update({
      where: { id: scheduleId },
      data: { dueDate: undefined, nextDueDate: null },
    }).catch(() => undefined);
    return;
  }
  const first = toCalendarDate(open[0].dueDate);
  const second = open[1] ? toCalendarDate(open[1].dueDate) : null;
  await tx.paymentSchedule.update({
    where: { id: scheduleId },
    data: { dueDate: open[0].dueDate, nextDueDate: second ? new Date(`${second}T00:00:00.000Z`) : null },
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * A schedule may only point at a penalty rule that exists and is not
 * archived (archiving a rule detaches every assignment in the same tx).
 * Passing null means "back to the global rule".
 */
async function assertPenaltyRuleAssignable(ruleId: string | null | undefined, tx?: Tx): Promise<void> {
  if (!ruleId) return;
  const client = tx ?? prisma;
  const rule = await client.penaltyRule.findUnique({ where: { id: ruleId }, select: { id: true, deletedAt: true } });
  if (!rule) throw errors.notFound('Penalty rule not found');
  if (rule.deletedAt) throw errors.conflict('That penalty rule is archived — restore it before assigning it');
}

export async function createSchedule(
  input: CreateScheduleInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ScheduleDto> {
  const member = await prisma.member.findUnique({ where: { id: input.memberId } });
  if (!member) throw errors.notFound('Member not found');
  if (member.status === 'ARCHIVED') throw errors.conflict('Cannot create a schedule for an archived member');
  const resolvedAmount = input.amountMinor ?? member.defaultAmountMinor;
  if (!resolvedAmount || resolvedAmount <= 0n) {
    throw errors.validation('Payment amount is required when member has no default amount');
  }
  if (!isCalendarDate(input.startDate)) throw errors.validation('Start date must be YYYY-MM-DD');
  if (input.endDate && compareDates(input.endDate, input.startDate) < 0) {
    throw errors.validation('End date cannot be before the start date');
  }
  const grace = input.gracePeriodDays ?? 0;
  if (grace < 0 || grace > 365) throw errors.validation('Grace period must be between 0 and 365 days');

  const custom = input.customRecurrence ?? null;
  if (input.recurrenceType === 'EXPLICIT_DATES' && !(custom?.dates?.length)) {
    throw errors.validation('At least one explicit due date is required');
  }
  if (input.recurrenceType === 'CUSTOM' && !custom) {
    throw errors.validation('Custom recurrence configuration is required');
  }
  if (custom?.dates) {
    const invalid = custom.dates.filter((d) => !isCalendarDate(d));
    if (invalid.length) throw errors.validation('Explicit due dates must be YYYY-MM-DD', invalid);
    const sorted = [...custom.dates].sort();
    if (new Set(sorted).size !== sorted.length) throw errors.validation('Explicit due dates must be unique');
  }

  const firstDue = firstOccurrenceDate({ startDate: input.startDate, recurrenceType: input.recurrenceType, custom });

  await assertPenaltyRuleAssignable(input.penaltyRuleId);

  const schedule = await withTransaction(async (tx) => {
    const created = await tx.paymentSchedule.create({
      data: {
        memberId: input.memberId,
        amountMinor: resolvedAmount,
        startDate: new Date(`${input.startDate}T00:00:00.000Z`),
        dueDate: new Date(`${firstDue}T00:00:00.000Z`),
        nextDueDate: new Date(`${firstDue}T00:00:00.000Z`),
        recurrenceType: input.recurrenceType,
        intervalMonths: input.intervalMonths ?? 1,
        customRecurrence: (custom ?? undefined) as never,
        gracePeriodDays: grace,
        status: 'ACTIVE',
        endDate: input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null,
        notes: input.notes?.trim() || null,
        penaltyRuleId: input.penaltyRuleId ?? null,
      },
    });

    if (input.recurrenceType === 'EXPLICIT_DATES') {
      for (const date of [...(custom?.dates ?? [])].sort()) {
        await insertOccurrence(tx, created, date);
      }
      await refreshScheduleDueDates(tx, created.id);
    } else {
      await ensureOccurrences(created.id, OCCURRENCE_HORIZON_DAYS, tx);
    }

    await recordAudit({
      adminId: ctx.adminId,
      action: 'SCHEDULE_CREATED',
      entityType: 'payment_schedule',
      entityId: created.id,
      after: {
        memberId: input.memberId,
        amountMinor: resolvedAmount.toString(),
        startDate: input.startDate,
        recurrenceType: input.recurrenceType,
        intervalMonths: input.intervalMonths ?? 1,
        firstDue,
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    return created;
  });

  return getSchedule(schedule.id);
}

/**
 * Editing a schedule only touches OPEN future occurrences — payments, closed
 * occurrences, penalties and receipts are never rewritten.
 */
export async function updateSchedule(
  id: string,
  input: UpdateScheduleInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<{ schedule: ScheduleDto; modifiedOccurrences: number; untouchedOccurrences: number }> {
  const existing = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!existing) throw errors.notFound('Schedule not found');
  if (existing.status === 'CANCELLED') throw errors.conflict('Cancelled schedules cannot be edited');

  if (input.gracePeriodDays !== undefined && (input.gracePeriodDays < 0 || input.gracePeriodDays > 365)) {
    throw errors.validation('Grace period must be between 0 and 365 days');
  }
  if (input.amountMinor !== undefined && input.amountMinor <= 0n) {
    throw errors.validation('Payment amount must be greater than zero');
  }
  if (input.penaltyRuleId !== undefined) await assertPenaltyRuleAssignable(input.penaltyRuleId);

  const result = await withTransaction(async (tx) => {
    const data: Prisma.PaymentScheduleUpdateInput = {};
    if (input.amountMinor !== undefined) data.amountMinor = input.amountMinor;
    if (input.startDate !== undefined) data.startDate = new Date(`${input.startDate}T00:00:00.000Z`);
    if (input.dueDate !== undefined) {
      if (!isCalendarDate(input.dueDate)) throw errors.validation('Due date must be YYYY-MM-DD');
      data.dueDate = new Date(`${input.dueDate}T00:00:00.000Z`);
    }
    if (input.gracePeriodDays !== undefined) data.gracePeriodDays = input.gracePeriodDays;
    if (input.endDate !== undefined) data.endDate = input.endDate ? new Date(`${input.endDate}T00:00:00.000Z`) : null;
    if (input.notes !== undefined) data.notes = input.notes?.trim() || null;
    if (input.customRecurrence !== undefined) data.customRecurrence = (input.customRecurrence ?? undefined) as never;
    if (input.penaltyRuleId !== undefined) data.penaltyRule = input.penaltyRuleId ? { connect: { id: input.penaltyRuleId } } : { disconnect: true };

    if (Object.keys(data).length) await tx.paymentSchedule.update({ where: { id }, data });

    const today = todayIn();
    let modified = 0;

    if (input.dueDate !== undefined) {
      if (!isCalendarDate(input.dueDate)) throw errors.validation('Due date must be YYYY-MM-DD');
      const applyToFuture = input.applyToFutureOccurrences ?? true;
      if (applyToFuture) {
        // Move every unpaid, not-yet-overdue occurrence by the same offset so
        // the rhythm of the schedule is preserved.
        const anchor = toCalendarDate(existing.dueDate);
        const offset = diffDays(anchor, input.dueDate);
        const open = await tx.scheduleOccurrence.findMany({
          where: { scheduleId: id, status: { in: ['OPEN', 'PARTIALLY_PAID'] }, dueDate: { gte: new Date(`${anchor}T00:00:00.000Z`) } },
        });
        for (const occ of open) {
          const current = toCalendarDate(occ.dueDate);
          const moved = addDays(current, offset);
          if (moved === current) continue;
          const clash = await tx.scheduleOccurrence.findUnique({
            where: { scheduleId_dueDate: { scheduleId: id, dueDate: new Date(`${moved}T00:00:00.000Z`) } },
            select: { id: true },
          });
          if (clash && clash.id !== occ.id) continue;
          await tx.scheduleOccurrence.update({ where: { id: occ.id }, data: { dueDate: new Date(`${moved}T00:00:00.000Z`) } });
          modified += 1;
        }
      } else {
        const open = await tx.scheduleOccurrence.findMany({
          where: { scheduleId: id, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
          orderBy: { dueDate: 'asc' },
          take: 1,
        });
        if (open.length) {
          await tx.scheduleOccurrence.update({
            where: { id: open[0].id },
            data: { dueDate: new Date(`${input.dueDate}T00:00:00.000Z`) },
          });
          modified += 1;
        }
      }
    }

    if (input.amountMinor !== undefined) {
      const future = await tx.scheduleOccurrence.findMany({
        where: {
          scheduleId: id,
          status: 'OPEN',
          paidMinor: 0,
          penaltyMinor: 0,
          dueDate: { gte: new Date(`${today}T00:00:00.000Z`) },
        },
      });
      for (const occ of future) {
        if (occ.amountMinor === input.amountMinor) continue;
        await tx.scheduleOccurrence.update({ where: { id: occ.id }, data: { amountMinor: input.amountMinor } });
        modified += 1;
      }
    }

    const untouched = await tx.scheduleOccurrence.count({
      where: {
        scheduleId: id,
        OR: [{ status: { in: ['PAID', 'CANCELLED'] } }, { paidMinor: { gt: 0 } }, { penaltyMinor: { gt: 0 } }],
      },
    });

    await refreshScheduleDueDates(tx, id);
    await ensureOccurrences(id, OCCURRENCE_HORIZON_DAYS, tx);

    await recordAudit({
      adminId: ctx.adminId,
      action: 'SCHEDULE_UPDATED',
      entityType: 'payment_schedule',
      entityId: id,
      before: {
        amountMinor: existing.amountMinor.toString(),
        dueDate: toCalendarDate(existing.dueDate),
        gracePeriodDays: existing.gracePeriodDays,
      },
      after: input as Record<string, unknown>,
      metadata: { modifiedOccurrences: modified },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });

    return { modified, untouched };
  });

  return { schedule: await getSchedule(id), modifiedOccurrences: result.modified, untouchedOccurrences: result.untouched };
}

export async function pauseSchedule(
  id: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ScheduleDto> {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule) throw errors.notFound('Schedule not found');
  if (schedule.status !== 'ACTIVE') throw errors.conflict(`Only active schedules can be paused (current: ${schedule.status})`);
  await prisma.paymentSchedule.update({ where: { id }, data: { status: 'PAUSED', pausedAt: new Date() } });
  await recordAudit({ adminId: ctx.adminId, action: 'SCHEDULE_PAUSED', entityType: 'payment_schedule', entityId: id, ip: ctx.ip });
  return getSchedule(id);
}

export async function resumeSchedule(
  id: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ScheduleDto> {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule) throw errors.notFound('Schedule not found');
  if (schedule.status !== 'PAUSED') throw errors.conflict(`Only paused schedules can be resumed (current: ${schedule.status})`);
  await prisma.paymentSchedule.update({ where: { id }, data: { status: 'ACTIVE', pausedAt: null } });
  await ensureOccurrences(id);
  await recordAudit({ adminId: ctx.adminId, action: 'SCHEDULE_RESUMED', entityType: 'payment_schedule', entityId: id, ip: ctx.ip });
  return getSchedule(id);
}

export async function cancelSchedule(
  id: string,
  reason: string | undefined,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ScheduleDto> {
  const schedule = await prisma.paymentSchedule.findUnique({ where: { id } });
  if (!schedule) throw errors.notFound('Schedule not found');
  if (schedule.status === 'CANCELLED') return getSchedule(id);

  const openBalance = await getScheduleBalance(id);
  if (openBalance && openBalance.totalOutstanding > 0n) {
    // Cancelling an unpaid schedule is allowed, but the outstanding balance is
    // captured in the audit trail so the decision is never silent.
    await recordAudit({
      adminId: ctx.adminId,
      action: 'SCHEDULE_CANCELLED_WITH_BALANCE',
      entityType: 'payment_schedule',
      entityId: id,
      metadata: { outstandingMinor: openBalance.totalOutstanding.toString() },
      ip: ctx.ip,
    });
  }

  await withTransaction(async (tx) => {
    await tx.scheduleOccurrence.updateMany({
      where: { scheduleId: id, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
      data: { status: 'CANCELLED', closedAt: new Date() },
    });
    await tx.notificationJob.updateMany({
      where: { relatedType: 'schedule', relatedId: id, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'CANCELLED' },
    });
    await tx.paymentSchedule.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason?.trim() || null, nextDueDate: null },
    });
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'SCHEDULE_CANCELLED',
    entityType: 'payment_schedule',
    entityId: id,
    before: { status: schedule.status },
    after: { status: 'CANCELLED', reason },
    ip: ctx.ip,
  });
  return getSchedule(id);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function scheduleToDto(schedule: {
  id: string;
  memberId: string;
  amountMinor: bigint;
  startDate: Date;
  dueDate: Date;
  nextDueDate: Date | null;
  recurrenceType: RecurrenceType;
  intervalMonths: number;
  customRecurrence: unknown;
  gracePeriodDays: number;
  status: ScheduleStatus;
  endDate: Date | null;
  notes: string | null;
  penaltyRuleId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  member?: { fullName: string; memberNumber: string };
}, balance?: Awaited<ReturnType<typeof getScheduleBalance>>): ScheduleDto {
  const dto: ScheduleDto = {
    id: schedule.id,
    memberId: schedule.memberId,
    memberName: schedule.member?.fullName,
    memberNumber: schedule.member?.memberNumber,
    amountMinor: schedule.amountMinor.toString(),
    startDate: toCalendarDate(schedule.startDate),
    dueDate: toCalendarDate(schedule.dueDate),
    nextDueDate: schedule.nextDueDate ? toCalendarDate(schedule.nextDueDate) : null,
    recurrenceType: schedule.recurrenceType,
    intervalMonths: schedule.intervalMonths,
    customRecurrence: parseCustom(schedule.customRecurrence),
    gracePeriodDays: schedule.gracePeriodDays,
    status: schedule.status,
    endDate: schedule.endDate ? toCalendarDate(schedule.endDate) : null,
    notes: schedule.notes,
    penaltyRuleId: schedule.penaltyRuleId ?? null,
    createdAt: schedule.createdAt.toISOString(),
    updatedAt: schedule.updatedAt.toISOString(),
  };
  if (balance) {
    dto.balance = {
      openCount: Number(balance.openCount),
      principalOutstanding: balance.principalOutstanding.toString(),
      penaltyOutstanding: balance.penaltyOutstanding.toString(),
      penaltyApplied: balance.penaltyApplied.toString(),
      penaltyWaived: balance.penaltyWaived.toString(),
      paid: balance.paid.toString(),
      expected: balance.expected.toString(),
      overdueCount: Number(balance.overdueCount),
      overduePrincipal: balance.overduePrincipal.toString(),
      totalOutstanding: balance.totalOutstanding.toString(),
      dueDate: balance.dueDate,
      nextDueDate: balance.nextDueDate,
    };
  }
  return dto;
}

export async function getSchedule(id: string): Promise<ScheduleDto> {
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  if (!schedule) throw errors.notFound('Schedule not found');
  const balance = await getScheduleBalance(id);
  return scheduleToDto(schedule, balance);
}

export interface ListSchedulesQuery {
  memberId?: string;
  status?: ScheduleStatus | 'ALL';
  page?: number;
  pageSize?: number;
  view?: 'upcoming' | 'overdue' | 'all';
}

export async function listSchedules(query: ListSchedulesQuery): Promise<{
  items: ScheduleDto[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 25));
  const today = new Date(`${todayIn()}T00:00:00.000Z`);

  const where: Prisma.PaymentScheduleWhereInput = {};
  if (query.memberId) where.memberId = query.memberId;
  if (query.status && query.status !== 'ALL') where.status = query.status;

  if (query.view === 'upcoming') {
    where.status = 'ACTIVE';
    where.dueDate = { gte: today };
  } else if (query.view === 'overdue') {
    where.status = 'ACTIVE';
    where.dueDate = { lt: today };
    where.occurrences = { some: { status: { in: ['OPEN', 'PARTIALLY_PAID'] }, dueDate: { lt: today } } };
  }

  const [total, schedules] = await Promise.all([
    prisma.paymentSchedule.count({ where }),
    prisma.paymentSchedule.findMany({
      where,
      include: { member: { select: { fullName: true, memberNumber: true } } },
      orderBy: { dueDate: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  const items: ScheduleDto[] = [];
  for (const s of schedules) {
    const balance = await getScheduleBalance(s.id);
    items.push(scheduleToDto(s, balance));
  }

  return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export interface OccurrenceDto {
  id: string;
  scheduleId: string;
  memberId: string;
  memberName?: string;
  memberNumber?: string;
  sequence: number;
  dueDate: CalendarDate;
  amountMinor: string;
  paidMinor: string;
  penaltyMinor: string;
  waivedMinor: string;
  penaltyPaidMinor: string;
  status: string;
  daysOverdue: number;
  outstandingMinor: string;
  principalOutstandingMinor: string;
  penaltyOutstandingMinor: string;
  graceUntil: CalendarDate | null;
  graceReason: string | null;
  gracePausedDays: number;
  markedOverdueAt: string | null;
  reminderCount: number;
}

export function occurrenceToDto(occ: {
  id: string;
  scheduleId: string;
  memberId: string;
  sequence: number;
  dueDate: Date;
  amountMinor: bigint;
  paidMinor: bigint;
  penaltyMinor: bigint;
  waivedMinor: bigint;
  penaltyPaidMinor: bigint;
  status: string;
  graceUntil?: Date | null;
  graceReason?: string | null;
  gracePausedDays?: number;
  markedOverdueAt?: Date | null;
  reminderCount?: number;
  member?: { fullName: string; memberNumber: string };
}): OccurrenceDto {
  const dueDate = toCalendarDate(occ.dueDate);
  const today = todayIn();
  const daysOverdue = occ.status !== 'PAID' && occ.status !== 'CANCELLED' && compareDates(dueDate, today) < 0
    ? diffDays(dueDate, today)
    : 0;
  const principalOutRaw = occ.amountMinor - (occ.paidMinor - occ.penaltyPaidMinor);
  const penaltyOutRaw = occ.penaltyMinor - occ.waivedMinor - occ.penaltyPaidMinor;
  const principalOutstanding = principalOutRaw > 0n ? principalOutRaw : 0n;
  const penaltyOutstanding = penaltyOutRaw > 0n ? penaltyOutRaw : 0n;
  const outstanding = principalOutstanding + penaltyOutstanding;
  return {
    id: occ.id,
    scheduleId: occ.scheduleId,
    memberId: occ.memberId,
    memberName: occ.member?.fullName,
    memberNumber: occ.member?.memberNumber,
    sequence: occ.sequence,
    dueDate,
    amountMinor: occ.amountMinor.toString(),
    paidMinor: occ.paidMinor.toString(),
    penaltyMinor: occ.penaltyMinor.toString(),
    waivedMinor: occ.waivedMinor.toString(),
    penaltyPaidMinor: occ.penaltyPaidMinor.toString(),
    status: occ.status,
    daysOverdue,
    outstandingMinor: outstanding.toString(),
    principalOutstandingMinor: principalOutstanding.toString(),
    penaltyOutstandingMinor: penaltyOutstanding.toString(),
    graceUntil: occ.graceUntil ? toCalendarDate(occ.graceUntil) : null,
    graceReason: occ.graceReason ?? null,
    gracePausedDays: occ.gracePausedDays ?? 0,
    markedOverdueAt: occ.markedOverdueAt ? occ.markedOverdueAt.toISOString() : null,
    reminderCount: occ.reminderCount ?? 0,
  };
}

export async function markOccurrenceNotPaid(
  occurrenceId: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<OccurrenceDto> {
  const occ = await prisma.scheduleOccurrence.findUnique({
    where: { id: occurrenceId },
    include: { member: { select: { fullName: true, memberNumber: true, status: true } } },
  });
  if (!occ) throw errors.notFound('Occurrence not found');
  if (occ.status === 'PAID' || occ.status === 'CANCELLED') {
    throw errors.conflict('Closed occurrence cannot be marked as not paid');
  }

  await prisma.scheduleOccurrence.update({
    where: { id: occurrenceId },
    data: { markedOverdueAt: occ.markedOverdueAt ?? new Date() },
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'OCCURRENCE_MARKED_NOT_PAID',
    entityType: 'schedule_occurrence',
    entityId: occurrenceId,
    after: { markedOverdueAt: new Date().toISOString() },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  const { applyPenaltiesForOccurrence } = await import('./penaltyService');
  await applyPenaltiesForOccurrence(occurrenceId);

  const fresh = await prisma.scheduleOccurrence.findUniqueOrThrow({
    where: { id: occurrenceId },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  return occurrenceToDto(fresh);
}

export async function grantOccurrenceExtension(
  occurrenceId: string,
  input: { graceUntil: CalendarDate; reason: string },
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<OccurrenceDto> {
  if (!isCalendarDate(input.graceUntil)) throw errors.validation('Grace until date must be YYYY-MM-DD');
  if (!input.reason?.trim()) throw errors.validation('A reason is required to grant an extension');

  const today = todayIn();
  if (compareDates(input.graceUntil, today) < 0) {
    throw errors.validation('Extension date cannot be in the past');
  }

  const occ = await prisma.scheduleOccurrence.findUnique({
    where: { id: occurrenceId },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  if (!occ) throw errors.notFound('Occurrence not found');
  if (occ.status === 'PAID' || occ.status === 'CANCELLED') {
    throw errors.conflict('Closed occurrence cannot be extended');
  }

  const todayPenalty = await prisma.penalty.findUnique({
    where: { occurrenceId_penaltyDate: { occurrenceId, penaltyDate: new Date(`${today}T00:00:00.000Z`) } },
  });
  const dueDate = toCalendarDate(occ.dueDate);
  const pauseStart = compareDates(today, dueDate) > 0 ? today : addDays(dueDate, 1);
  const additionalPaused =
    compareDates(input.graceUntil, pauseStart) >= 0
      ? diffDays(pauseStart, input.graceUntil) + (todayPenalty ? 0 : 1)
      : 0;

  const updated = await prisma.scheduleOccurrence.update({
    where: { id: occurrenceId },
    data: {
      graceUntil: new Date(`${input.graceUntil}T00:00:00.000Z`),
      graceReason: input.reason.trim(),
      gracePausedDays: occ.gracePausedDays + Math.max(0, additionalPaused),
    },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'OCCURRENCE_GRACE_GRANTED',
    entityType: 'schedule_occurrence',
    entityId: occurrenceId,
    before: { graceUntil: occ.graceUntil ? toCalendarDate(occ.graceUntil) : null, graceReason: occ.graceReason },
    after: { graceUntil: input.graceUntil, graceReason: input.reason.trim(), gracePausedDays: updated.gracePausedDays },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return occurrenceToDto(updated);
}

export async function listOccurrences(query: {
  memberId?: string;
  scheduleId?: string;
  view?: 'upcoming' | 'overdue' | 'open' | 'all';
  from?: CalendarDate;
  to?: CalendarDate;
  page?: number;
  pageSize?: number;
}): Promise<{ items: OccurrenceDto[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(500, Math.max(1, query.pageSize ?? 50));
  const today = new Date(`${todayIn()}T00:00:00.000Z`);
  const where: Prisma.ScheduleOccurrenceWhereInput = {};

  if (query.memberId) where.memberId = query.memberId;
  if (query.scheduleId) where.scheduleId = query.scheduleId;
  if (query.view === 'open' || query.view === 'upcoming') where.status = { in: ['OPEN', 'PARTIALLY_PAID'] };
  if (query.view === 'overdue') {
    where.status = { in: ['OPEN', 'PARTIALLY_PAID'] };
    where.dueDate = { lt: today };
  }
  if (query.from || query.to) {
    where.dueDate = {
      ...(query.from ? { gte: new Date(`${query.from}T00:00:00.000Z`) } : {}),
      ...(query.to ? { lte: new Date(`${query.to}T00:00:00.000Z`) } : {}),
    };
  }

  const [total, rows] = await Promise.all([
    prisma.scheduleOccurrence.count({ where }),
    prisma.scheduleOccurrence.findMany({
      where,
      include: { member: { select: { fullName: true, memberNumber: true } } },
      orderBy: { dueDate: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return {
    items: rows.map(occurrenceToDto),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}
