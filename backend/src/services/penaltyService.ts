import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { addDays, CalendarDate, compareDates, diffDays, toCalendarDate, todayIn } from '../lib/dates';
import { minorToString } from '../lib/money';
import { recordAudit } from './auditService';
import { getPenaltySettings } from './settingsService';
import type { PenaltyMethod, PenaltyFrequency, Prisma } from '@prisma/client';

// ---------------------------------------------------------------------------
// Rule shapes (params JSON)
// ---------------------------------------------------------------------------
// FIXED_DAILY:      { dailyAmountMinor: "1000" }
// PROGRESSIVE_DAILY:{ stepAmountMinor: "1000" } or { steps: ["1000","2000", ...] }
// CUSTOM_RULE:      { rules: [{ fromDay: 1, toDay: 3, amountMinor: "1000" }], defaultAmountMinor: "500" }
// FIXED_ONE_TIME:   { oneTimeAmountMinor: "1000" }

export interface PenaltyRuleRow {
  id: string;
  name: string;
  method: PenaltyMethod;
  enabled: boolean;
  isDefault: boolean;
  gracePeriodDays: number;
  maxPenaltyMinor: bigint | null;
  penaltyStartDate: Date | null;
  frequency: PenaltyFrequency;
  params: unknown;
  effectiveFrom: Date;
  version: number;
}

function toMinor(value: unknown, fallback = 0n): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.round(value));
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return fallback;
}

/** Pure, exact (integer only) penalty amount for a single overdue day. */
export function penaltyAmountForDay(rule: PenaltyRuleRow, day: number): bigint {
  if (day < 1) return 0n;
  const params = (rule.params ?? {}) as Record<string, unknown>;
  switch (rule.method) {
    case 'NONE':
      return 0n;
    case 'FIXED_DAILY':
      return toMinor(params.dailyAmountMinor, 0n);
    case 'PROGRESSIVE_DAILY': {
      const steps = Array.isArray(params.steps) ? (params.steps as unknown[]) : null;
      if (steps?.length) {
        const idx = day <= steps.length ? day - 1 : steps.length - 1; // extrapolate with last step
        return toMinor(steps[idx], 0n);
      }
      const step = toMinor(params.stepAmountMinor, 0n);
      return step * BigInt(day);
    }
    case 'CUSTOM_RULE': {
      const rules = Array.isArray(params.rules) ? (params.rules as Array<Record<string, unknown>>) : [];
      const match = rules.find((r) => {
        const from = Number(r.fromDay ?? 1);
        const to = r.toDay === null || r.toDay === undefined ? Number.MAX_SAFE_INTEGER : Number(r.toDay);
        return day >= from && day <= to;
      });
      if (match) return toMinor(match.amountMinor, 0n);
      return toMinor(params.defaultAmountMinor, 0n);
    }
    case 'FIXED_ONE_TIME':
      return day === 1 ? toMinor(params.oneTimeAmountMinor, 0n) : 0n;
    default:
      return 0n;
  }
}

/** Which overdue days (1-based, after grace) actually incur a charge. */
export function chargeableDays(rule: PenaltyRuleRow, chargeableCount: number): number[] {
  const days: number[] = [];
  for (let d = 1; d <= chargeableCount; d++) {
    if (rule.frequency === 'DAILY') days.push(d);
    else if (rule.frequency === 'WEEKLY' && (d - 1) % 7 === 0) days.push(d);
    else if (rule.frequency === 'ONCE' && d === 1) days.push(d);
  }
  return days;
}

export interface PenaltyCalculationContext {
  dueDate: CalendarDate;
  today: CalendarDate;
  scheduleGraceDays: number;
  rule: PenaltyRuleRow;
  alreadyCharged: bigint;
  existingDays: Set<string>; // ISO penalty dates already recorded for the occurrence
  graceUntil?: CalendarDate | null;
  gracePausedDays?: number;
  graceResumeMode?: 'resume' | 'restart';
}

export interface PlannedPenalty {
  day: number; // 1-based overdue day after grace
  penaltyDate: CalendarDate;
  amountMinor: bigint;
}

/**
 * Plans the penalties that still need to be recorded for one occurrence.
 * Deterministic, integer-only, and never exceeds the configured maximum.
 */
export function planPenalties(ctx: PenaltyCalculationContext): PlannedPenalty[] {
  const { rule, dueDate, today } = ctx;
  if (!rule.enabled) return [];
  if (rule.method === 'NONE') return [];
  if (rule.penaltyStartDate && compareDates(toCalendarDate(rule.penaltyStartDate), dueDate) > 0) {
    // The rule only applies to installments due on/after its start date.
    return [];
  }

  // If a grace extension is currently active, do not charge new penalties.
  if (ctx.graceUntil && compareDates(today, ctx.graceUntil) <= 0) {
    return [];
  }

  let overdueDays = diffDays(dueDate, today);
  let grace = Math.max(0, rule.gracePeriodDays, ctx.scheduleGraceDays);
  let paused = ctx.graceUntil ? Math.max(0, ctx.gracePausedDays ?? 0) : 0;

  if (ctx.graceUntil && compareDates(today, ctx.graceUntil) > 0 && ctx.graceResumeMode === 'restart') {
    overdueDays = diffDays(ctx.graceUntil, today);
    grace = 0;
    paused = 0;
  }

  if (overdueDays <= 0) return [];
  const chargeableCount = overdueDays - grace - paused;
  if (chargeableCount <= 0) return [];

  const planned: PlannedPenalty[] = [];
  let runningTotal = ctx.alreadyCharged;
  const max = rule.maxPenaltyMinor;

  for (const day of chargeableDays(rule, chargeableCount)) {
    let penaltyDate = addDays(dueDate, grace + day - 1);
    if (ctx.graceUntil && compareDates(today, ctx.graceUntil) > 0 && ctx.graceResumeMode === 'restart') {
      penaltyDate = addDays(ctx.graceUntil, day);
    } else if (ctx.graceUntil && compareDates(penaltyDate, ctx.graceUntil) <= 0 && !ctx.existingDays.has(penaltyDate)) {
      penaltyDate = addDays(dueDate, grace + paused + day - 1);
    }
    if (ctx.existingDays.has(penaltyDate)) continue; // duplicate-day guard
    const amount = penaltyAmountForDay(rule, day);
    if (amount <= 0n) continue;
    if (max !== null && runningTotal + amount > max) {
      if (runningTotal >= max) break;
      const remaining = max - runningTotal; // partial top-up to respect the cap exactly
      if (remaining <= 0n) break;
      planned.push({ day, penaltyDate, amountMinor: remaining });
      runningTotal += remaining;
      break;
    }
    planned.push({ day, penaltyDate, amountMinor: amount });
    runningTotal += amount;
  }
  return planned;
}

export async function getActivePenaltyRule(tx?: Tx): Promise<PenaltyRuleRow | null> {
  const client = tx ?? prisma;
  const rule = await client.penaltyRule.findFirst({
    where: { enabled: true, effectiveFrom: { lte: new Date() } },
    orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
  });
  return rule as PenaltyRuleRow | null;
}

export async function getEffectiveRule(tx?: Tx): Promise<PenaltyRuleRow> {
  const rule = await getActivePenaltyRule(tx);
  if (!rule) {
    return {
      id: '',
      name: 'Penalties disabled',
      method: 'NONE',
      enabled: false,
      isDefault: true,
      gracePeriodDays: 0,
      maxPenaltyMinor: null,
      penaltyStartDate: null,
      frequency: 'DAILY',
      params: {},
      effectiveFrom: new Date(0),
      version: 0,
    };
  }
  return rule;
}

/**
 * Records every missing penalty day for one occurrence.
 * The unique index on (occurrence_id, penalty_date) makes this idempotent:
 * concurrent or repeated runs can never charge the same day twice.
 */
export async function applyPenaltiesForOccurrence(
  occurrenceId: string,
  tx?: Tx,
): Promise<{ created: number; amounts: bigint }> {
  const run = async (client: Tx): Promise<{ created: number; amounts: bigint }> => {
    const settings = await getPenaltySettings();
    if (!settings.enabled) return { created: 0, amounts: 0n };

    const occurrence = await client.scheduleOccurrence.findUnique({
      where: { id: occurrenceId },
      include: { schedule: true },
    });
    if (!occurrence) return { created: 0, amounts: 0n };
    if (occurrence.status === 'PAID' || occurrence.status === 'CANCELLED' || occurrence.status === 'WRITTEN_OFF') {
      return { created: 0, amounts: 0n };
    }
    // Never charge a fully paid installment.
    const principalPaid = occurrence.paidMinor - occurrence.penaltyPaidMinor;
    if (principalPaid >= occurrence.amountMinor) return { created: 0, amounts: 0n };

    const rule = await getEffectiveRule(client);
    if (!rule.enabled || rule.method === 'NONE') return { created: 0, amounts: 0n };

    const dueDate = toCalendarDate(occurrence.dueDate);
    const today = todayIn();

    const existing = await client.penalty.findMany({
      where: { occurrenceId },
      select: { penaltyDate: true, amountMinor: true, waivedMinor: true },
    });
    const existingDays = new Set(existing.map((p) => toCalendarDate(p.penaltyDate)));
    const alreadyCharged = existing.reduce((acc, p) => acc + p.amountMinor - p.waivedMinor, 0n);

    const plan = planPenalties({
      dueDate,
      today,
      scheduleGraceDays: occurrence.schedule.gracePeriodDays,
      rule,
      alreadyCharged,
      existingDays,
      graceUntil: occurrence.graceUntil ? toCalendarDate(occurrence.graceUntil) : null,
      gracePausedDays: occurrence.gracePausedDays,
      graceResumeMode: settings.graceResumeMode,
    });

    if (!plan.length) return { created: 0, amounts: 0n };

    const snapshot = {
      ruleId: rule.id,
      ruleName: rule.name,
      ruleVersion: rule.version,
      method: rule.method,
      frequency: rule.frequency,
      params: rule.params,
      gracePeriodDays: Math.max(rule.gracePeriodDays, occurrence.schedule.gracePeriodDays),
      maxPenaltyMinor: rule.maxPenaltyMinor === null ? null : rule.maxPenaltyMinor.toString(),
      calculatedAt: new Date().toISOString(),
      timezone: process.env.APP_TIMEZONE ?? 'Africa/Addis_Ababa',
    };

    let created = 0;
    let amounts = 0n;

    for (const item of plan) {
      try {
        await client.penalty.create({
          data: {
            memberId: occurrence.memberId,
            scheduleId: occurrence.scheduleId,
            occurrenceId: occurrence.id,
            ruleId: rule.id || null,
            penaltyDate: new Date(`${item.penaltyDate}T00:00:00.000Z`),
            daysOverdue: item.day,
            amountMinor: item.amountMinor,
            status: 'APPLIED',
            method: rule.method,
            ruleSnapshot: snapshot as never,
          },
        });
        created += 1;
        amounts += item.amountMinor;
      } catch (err) {
        // Unique violation = the day was already charged by a concurrent run.
        if ((err as { code?: string }).code === 'P2002') continue;
        throw err;
      }
    }

    if (created > 0) {
      // Increment only the days this transaction actually created. Writing an
      // absolute total computed from the occurrence row read at the top of the
      // transaction would be a lost update: the 06:15 penalty scan and the
      // overdue SMS scan can run concurrently, and whichever commits second
      // would erase the other's penalty days.
      await client.scheduleOccurrence.update({
        where: { id: occurrence.id },
        data: { penaltyMinor: { increment: amounts } },
      });
    }
    return { created, amounts };
  };

  if (tx) return run(tx);
  return withTransaction(run);
}

/** Applies penalties for every overdue installment of one schedule. */
export async function applyPenaltiesForSchedule(
  scheduleId: string,
  tx?: Tx,
): Promise<{ created: number; amounts: bigint }> {
  const run = async (client: Tx) => {
    const today = new Date(`${todayIn()}T00:00:00.000Z`);
    const overdue = await client.scheduleOccurrence.findMany({
      where: { scheduleId, status: { in: ['OPEN', 'PARTIALLY_PAID'] }, dueDate: { lt: today } },
      select: { id: true },
    });
    let created = 0;
    let amounts = 0n;
    for (const occ of overdue) {
      const res = await applyPenaltiesForOccurrence(occ.id, client);
      created += res.created;
      amounts += res.amounts;
    }
    return { created, amounts };
  };
  if (tx) return run(tx);
  return withTransaction(run);
}

/** Scans every schedule that has at least one overdue installment. */
export async function applyPenaltiesForAllSchedules(): Promise<{ created: number; amounts: bigint; schedules: number }> {
  const today = new Date(`${todayIn()}T00:00:00.000Z`);
  const schedules = await prisma.paymentSchedule.findMany({
    where: { status: { in: ['ACTIVE', 'PAUSED'] }, occurrences: { some: { status: { in: ['OPEN', 'PARTIALLY_PAID'] }, dueDate: { lt: today } } } },
    select: { id: true },
  });
  let created = 0;
  let amounts = 0n;
  for (const s of schedules) {
    const res = await applyPenaltiesForSchedule(s.id);
    created += res.created;
    amounts += res.amounts;
  }
  return { created, amounts, schedules: schedules.length };
}

// ---------------------------------------------------------------------------
// Manual adjustments
// ---------------------------------------------------------------------------

export interface PenaltyAdjustmentInput {
  amountMinor?: bigint; // partial waiver amount
  waiveAll?: boolean;
  reason: string;
}

export async function waivePenalty(
  penaltyId: string,
  input: PenaltyAdjustmentInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<PenaltyDto> {
  if (!input.reason?.trim()) throw errors.validation('A reason is required for every penalty adjustment');

  const penalty = await prisma.penalty.findUnique({ where: { id: penaltyId } });
  if (!penalty) throw errors.notFound('Penalty not found');
  if (penalty.status === 'CANCELLED') throw errors.conflict('Cancelled penalties cannot be adjusted');
  if (penalty.status === 'FULLY_WAIVED') throw errors.conflict('This penalty is already fully waived');

  const remaining = penalty.amountMinor - penalty.waivedMinor;
  if (remaining <= 0n) throw errors.conflict('Nothing left to waive on this penalty');

  let waiver = input.waiveAll ? remaining : (input.amountMinor ?? 0n);
  if (waiver <= 0n) throw errors.validation('Waiver amount must be greater than zero');
  if (waiver > remaining) {
    throw errors.validation(`Waiver cannot exceed the outstanding penalty (${remaining.toString()} minor units)`);
  }

  const newWaived = penalty.waivedMinor + waiver;
  const status = newWaived >= penalty.amountMinor ? 'FULLY_WAIVED' : 'PARTIALLY_WAIVED';

  await withTransaction(async (tx) => {
    await tx.penalty.update({
      where: { id: penaltyId },
      data: { waivedMinor: newWaived, status, adjustmentReason: input.reason.trim(), adjustedById: ctx.adminId },
    });
    await tx.scheduleOccurrence.update({
      where: { id: penalty.occurrenceId },
      data: { waivedMinor: { increment: waiver } },
    });
    await recordAudit({
      adminId: ctx.adminId,
      action: 'PENALTY_WAIVED',
      entityType: 'penalty',
      entityId: penaltyId,
      before: { waivedMinor: penalty.waivedMinor.toString(), status: penalty.status },
      after: { waivedMinor: newWaived.toString(), status },
      metadata: {
        waivedNow: waiver.toString(),
        reason: input.reason.trim(),
        scheduleId: penalty.scheduleId,
        penaltyDate: toCalendarDate(penalty.penaltyDate),
      },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  });

  return getPenalty(penaltyId);
}

export interface ManualPenaltyInput {
  scheduleId: string;
  occurrenceId?: string;
  amountMinor: bigint;
  reason: string;
  penaltyDate?: CalendarDate;
}

/** Manual penalty addition — always audited and never duplicating a day. */
export async function addManualPenalty(
  input: ManualPenaltyInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<PenaltyDto> {
  if (!input.reason?.trim()) throw errors.validation('A reason is required for a manual penalty');
  if (input.amountMinor <= 0n) throw errors.validation('Penalty amount must be greater than zero');

  const occurrence = input.occurrenceId
    ? await prisma.scheduleOccurrence.findUnique({ where: { id: input.occurrenceId } })
    : await prisma.scheduleOccurrence.findFirst({
        where: { scheduleId: input.scheduleId, status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
        orderBy: { dueDate: 'asc' },
      });
  if (!occurrence) throw errors.notFound('No open installment found for this schedule');
  if (occurrence.scheduleId !== input.scheduleId) throw errors.validation('Installment does not belong to the schedule');

  const penaltyDate = input.penaltyDate ?? todayIn();
  const existing = await prisma.penalty.findUnique({
    where: { occurrenceId_penaltyDate: { occurrenceId: occurrence.id, penaltyDate: new Date(`${penaltyDate}T00:00:00.000Z`) } },
  });
  if (existing) throw errors.duplicate('A penalty already exists for that installment and date');

  const penalty = await withTransaction(async (tx) => {
    const created = await tx.penalty.create({
      data: {
        memberId: occurrence.memberId,
        scheduleId: occurrence.scheduleId,
        occurrenceId: occurrence.id,
        ruleId: null,
        penaltyDate: new Date(`${penaltyDate}T00:00:00.000Z`),
        daysOverdue: 0,
        amountMinor: input.amountMinor,
        status: 'APPLIED',
        method: 'CUSTOM_RULE',
        ruleSnapshot: {
          source: 'MANUAL',
          reason: input.reason.trim(),
          calculatedAt: new Date().toISOString(),
        } as never,
        adjustmentReason: input.reason.trim(),
        adjustedById: ctx.adminId,
      },
    });
    await tx.scheduleOccurrence.update({
      where: { id: occurrence.id },
      data: { penaltyMinor: { increment: input.amountMinor } },
    });
    return created;
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'PENALTY_MANUAL_ADDED',
    entityType: 'penalty',
    entityId: penalty.id,
    after: {
      amountMinor: input.amountMinor.toString(),
      scheduleId: input.scheduleId,
      occurrenceId: occurrence.id,
      reason: input.reason.trim(),
    },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return getPenalty(penalty.id);
}

/** Cancels a penalty entirely (audit logged; the row is never deleted). */
export async function cancelPenalty(
  penaltyId: string,
  reason: string,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<PenaltyDto> {
  if (!reason?.trim()) throw errors.validation('A reason is required');
  const penalty = await prisma.penalty.findUnique({ where: { id: penaltyId } });
  if (!penalty) throw errors.notFound('Penalty not found');
  if (penalty.status === 'CANCELLED') return getPenalty(penaltyId);

  await withTransaction(async (tx) => {
    await tx.penalty.update({
      where: { id: penaltyId },
      data: { status: 'CANCELLED', adjustmentReason: reason.trim(), adjustedById: ctx.adminId },
    });
    await tx.scheduleOccurrence.update({
      where: { id: penalty.occurrenceId },
      data: { penaltyMinor: { decrement: penalty.amountMinor - penalty.waivedMinor } },
    });
    await recordAudit({
      adminId: ctx.adminId,
      action: 'PENALTY_CANCELLED',
      entityType: 'penalty',
      entityId: penaltyId,
      before: { status: penalty.status, amountMinor: penalty.amountMinor.toString() },
      after: { status: 'CANCELLED', reason: reason.trim() },
      ip: ctx.ip,
    });
  });
  return getPenalty(penaltyId);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface PenaltyDto {
  id: string;
  memberId: string;
  memberName?: string;
  memberNumber?: string;
  scheduleId: string;
  occurrenceId: string;
  penaltyDate: CalendarDate;
  daysOverdue: number;
  amountMinor: string;
  waivedMinor: string;
  status: string;
  method: string;
  ruleSnapshot: unknown;
  adjustmentReason: string | null;
  effectiveMinor: string;
  createdAt: string;
}

export function penaltyToDto(p: {
  id: string;
  memberId: string;
  scheduleId: string;
  occurrenceId: string;
  penaltyDate: Date;
  daysOverdue: number;
  amountMinor: bigint;
  waivedMinor: bigint;
  status: string;
  method: PenaltyMethod;
  ruleSnapshot: unknown;
  adjustmentReason: string | null;
  createdAt: Date;
  member?: { fullName: string; memberNumber: string };
}): PenaltyDto {
  return {
    id: p.id,
    memberId: p.memberId,
    memberName: p.member?.fullName,
    memberNumber: p.member?.memberNumber,
    scheduleId: p.scheduleId,
    occurrenceId: p.occurrenceId,
    penaltyDate: toCalendarDate(p.penaltyDate),
    daysOverdue: p.daysOverdue,
    amountMinor: minorToString(p.amountMinor),
    waivedMinor: minorToString(p.waivedMinor),
    effectiveMinor: minorToString(p.amountMinor - p.waivedMinor),
    status: p.status,
    method: p.method,
    ruleSnapshot: p.ruleSnapshot,
    adjustmentReason: p.adjustmentReason,
    createdAt: p.createdAt.toISOString(),
  };
}

export async function getPenalty(id: string): Promise<PenaltyDto> {
  const penalty = await prisma.penalty.findUnique({
    where: { id },
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
  if (!penalty) throw errors.notFound('Penalty not found');
  return penaltyToDto(penalty);
}

export async function listPenalties(query: {
  memberId?: string;
  scheduleId?: string;
  status?: string;
  from?: CalendarDate;
  to?: CalendarDate;
  page?: number;
  pageSize?: number;
}): Promise<{ items: PenaltyDto[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 25));
  const where: Prisma.PenaltyWhereInput = {};
  if (query.memberId) where.memberId = query.memberId;
  if (query.scheduleId) where.scheduleId = query.scheduleId;
  if (query.status) where.status = query.status as never;
  if (query.from || query.to) {
    where.penaltyDate = {
      ...(query.from ? { gte: new Date(`${query.from}T00:00:00.000Z`) } : {}),
      ...(query.to ? { lte: new Date(`${query.to}T00:00:00.000Z`) } : {}),
    };
  }
  const [total, rows] = await Promise.all([
    prisma.penalty.count({ where }),
    prisma.penalty.findMany({
      where,
      include: { member: { select: { fullName: true, memberNumber: true } } },
      orderBy: { penaltyDate: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    items: rows.map(penaltyToDto),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

// ---------------------------------------------------------------------------
// Rule configuration (versioned — history is never rewritten)
// ---------------------------------------------------------------------------

export interface CreatePenaltyRuleInput {
  name: string;
  method: PenaltyMethod;
  enabled?: boolean;
  isDefault?: boolean;
  gracePeriodDays?: number;
  maxPenaltyMinor?: bigint | null;
  penaltyStartDate?: CalendarDate | null;
  frequency?: PenaltyFrequency;
  params: Record<string, unknown>;
  effectiveFrom?: CalendarDate;
  notes?: string;
}

export async function createPenaltyRule(
  input: CreatePenaltyRuleInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<PenaltyRuleDto> {
  if (input.gracePeriodDays !== undefined && (input.gracePeriodDays < 0 || input.gracePeriodDays > 365)) {
    throw errors.validation('Grace period must be between 0 and 365 days');
  }
  validateRuleParams(input.method, input.params);

  const rule = await prisma.penaltyRule.create({
    data: {
      name: input.name,
      method: input.method,
      enabled: input.enabled ?? true,
      isDefault: input.isDefault ?? false,
      gracePeriodDays: input.gracePeriodDays ?? 0,
      maxPenaltyMinor: input.maxPenaltyMinor ?? null,
      penaltyStartDate: input.penaltyStartDate ? new Date(`${input.penaltyStartDate}T00:00:00.000Z`) : null,
      frequency: input.frequency ?? 'DAILY',
      params: input.params as never,
      effectiveFrom: input.effectiveFrom ? new Date(`${input.effectiveFrom}T00:00:00.000Z`) : new Date(),
      version: (await prisma.penaltyRule.count()) + 1,
      notes: input.notes ?? null,
    },
  });

  await recordAudit({
    adminId: ctx.adminId,
    action: 'PENALTY_RULE_CREATED',
    entityType: 'penalty_rule',
    entityId: rule.id,
    after: { name: rule.name, method: rule.method, params: rule.params, gracePeriodDays: rule.gracePeriodDays },
    ip: ctx.ip,
  });
  return ruleToDto(rule);
}

function validateRuleParams(method: PenaltyMethod, params: Record<string, unknown>): void {
  const requireNonNegativeInt = (value: unknown, label: string): bigint | null => {
    if (value === undefined || value === null) return null;
    try {
      const v = typeof value === 'bigint' ? value : BigInt(String(value));
      if (v < 0n) throw new Error('negative');
      return v;
    } catch {
      throw errors.validation(`${label} must be a non-negative integer amount in minor units`);
    }
  };
  switch (method) {
    case 'FIXED_DAILY':
      requireNonNegativeInt(params.dailyAmountMinor, 'dailyAmountMinor');
      break;
    case 'PROGRESSIVE_DAILY':
      if (params.steps) {
        if (!Array.isArray(params.steps)) throw errors.validation('steps must be an array');
        params.steps.forEach((s, i) => requireNonNegativeInt(s, `steps[${i}]`));
      } else {
        requireNonNegativeInt(params.stepAmountMinor, 'stepAmountMinor');
      }
      break;
    case 'CUSTOM_RULE':
      if (!Array.isArray(params.rules)) throw errors.validation('Custom rule requires a rules array');
      (params.rules as Array<Record<string, unknown>>).forEach((r, i) => {
        const from = Number(r.fromDay);
        const to = Number(r.toDay ?? Number.MAX_SAFE_INTEGER);
        if (!Number.isInteger(from) || from < 1) throw errors.validation(`rules[${i}].fromDay must be >= 1`);
        if (to < from) throw errors.validation(`rules[${i}].toDay must be >= fromDay`);
        requireNonNegativeInt(r.amountMinor, `rules[${i}].amountMinor`);
      });
      break;
    case 'FIXED_ONE_TIME':
      requireNonNegativeInt(params.oneTimeAmountMinor, 'oneTimeAmountMinor');
      break;
    default:
      break;
  }
}

export interface PenaltyRuleDto {
  id: string;
  name: string;
  method: PenaltyMethod;
  enabled: boolean;
  isDefault: boolean;
  gracePeriodDays: number;
  maxPenaltyMinor: string | null;
  penaltyStartDate: CalendarDate | null;
  frequency: PenaltyFrequency;
  params: unknown;
  effectiveFrom: string;
  version: number;
  notes: string | null;
  createdAt: string;
}

export function ruleToDto(r: {
  id: string;
  name: string;
  method: PenaltyMethod;
  enabled: boolean;
  isDefault: boolean;
  gracePeriodDays: number;
  maxPenaltyMinor: bigint | null;
  penaltyStartDate: Date | null;
  frequency: PenaltyFrequency;
  params: unknown;
  effectiveFrom: Date;
  version: number;
  notes: string | null;
  createdAt: Date;
}): PenaltyRuleDto {
  return {
    id: r.id,
    name: r.name,
    method: r.method,
    enabled: r.enabled,
    isDefault: r.isDefault,
    gracePeriodDays: r.gracePeriodDays,
    maxPenaltyMinor: r.maxPenaltyMinor === null ? null : r.maxPenaltyMinor.toString(),
    penaltyStartDate: r.penaltyStartDate ? toCalendarDate(r.penaltyStartDate) : null,
    frequency: r.frequency,
    params: r.params,
    effectiveFrom: r.effectiveFrom.toISOString(),
    version: r.version,
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listPenaltyRules(): Promise<PenaltyRuleDto[]> {
  const rules = await prisma.penaltyRule.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }] });
  return rules.map(ruleToDto);
}

/** Updates the live rule in place (audit logged); history lives in penalties.ruleSnapshot. */
export async function updatePenaltyRule(
  id: string,
  input: Partial<CreatePenaltyRuleInput>,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<PenaltyRuleDto> {
  const existing = await prisma.penaltyRule.findUnique({ where: { id } });
  if (!existing) throw errors.notFound('Penalty rule not found');
  if (input.params) validateRuleParams(input.method ?? existing.method, input.params);

  const data: Prisma.PenaltyRuleUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.method !== undefined) data.method = input.method;
  if (input.enabled !== undefined) data.enabled = input.enabled;
  if (input.isDefault !== undefined) data.isDefault = input.isDefault;
  if (input.gracePeriodDays !== undefined) data.gracePeriodDays = input.gracePeriodDays;
  if (input.maxPenaltyMinor !== undefined) data.maxPenaltyMinor = input.maxPenaltyMinor;
  if (input.penaltyStartDate !== undefined) {
    data.penaltyStartDate = input.penaltyStartDate ? new Date(`${input.penaltyStartDate}T00:00:00.000Z`) : null;
  }
  if (input.frequency !== undefined) data.frequency = input.frequency;
  if (input.params !== undefined) data.params = input.params as never;
  if (input.effectiveFrom !== undefined) data.effectiveFrom = new Date(`${input.effectiveFrom}T00:00:00.000Z`);
  if (input.notes !== undefined) data.notes = input.notes;

  const updated = await prisma.penaltyRule.update({ where: { id }, data });
  await recordAudit({
    adminId: ctx.adminId,
    action: 'PENALTY_RULE_UPDATED',
    entityType: 'penalty_rule',
    entityId: id,
    before: {
      name: existing.name,
      method: existing.method,
      params: existing.params,
      gracePeriodDays: existing.gracePeriodDays,
      enabled: existing.enabled,
    },
    after: data as Record<string, unknown>,
    ip: ctx.ip,
  });
  return ruleToDto(updated);
}
