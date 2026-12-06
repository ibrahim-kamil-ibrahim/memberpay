import { prisma } from '../db/prisma';
import { addDays, diffDays, todayIn, toCalendarDate } from '../lib/dates';
import { formatMinor } from '../lib/money';
import { logger } from '../lib/logger';
import { DeadJobError, enqueueJob, registerHandler } from '../queue';
import { applyPenaltiesForAllSchedules, applyPenaltiesForOccurrence, getEffectiveRule } from '../services/penaltyService';
import { ensureOccurrences, OCCURRENCE_HORIZON_DAYS, refreshScheduleDueDates } from '../services/scheduleService';
import { getReminders } from '../services/settingsService';
import { dateVar, moneyVar, processSmsLog, queueAutomaticSms } from '../services/smsService';
import { withTransaction } from '../db/prisma';
import type { NotificationJob, Prisma } from '@prisma/client';

interface OccurrenceRow {
  id: string;
  scheduleId: string;
  memberId: string;
  dueDate: Date;
  amountMinor: bigint;
  paidMinor: bigint;
  penaltyMinor: bigint;
  waivedMinor: bigint;
  penaltyPaidMinor: bigint;
  status: string;
  gracePeriodDays: number;
  graceUntil: Date | null;
  memberPhone: string;
  memberStatus: string;
  memberName: string;
  scheduleStatus: string;
}

const OPEN = ['OPEN', 'PARTIALLY_PAID'] as const;

function principalOut(o: OccurrenceRow): bigint {
  const v = o.amountMinor - (o.paidMinor - o.penaltyPaidMinor);
  return v > 0n ? v : 0n;
}

function penaltyOut(o: OccurrenceRow): bigint {
  const v = o.penaltyMinor - o.waivedMinor - o.penaltyPaidMinor;
  return v > 0n ? v : 0n;
}

async function loadOccurrences(where: Prisma.ScheduleOccurrenceWhereInput): Promise<OccurrenceRow[]> {
  return prisma.scheduleOccurrence.findMany({
    where,
    include: {
      member: { select: { phoneNumber: true, status: true, fullName: true } },
      schedule: { select: { status: true, gracePeriodDays: true } },
    },
  }).then((rows) =>
    rows.map((r) => ({
      id: r.id,
      scheduleId: r.scheduleId,
      memberId: r.memberId,
      dueDate: r.dueDate,
      amountMinor: r.amountMinor,
      paidMinor: r.paidMinor,
      penaltyMinor: r.penaltyMinor,
      waivedMinor: r.waivedMinor,
      penaltyPaidMinor: r.penaltyPaidMinor,
      status: r.status,
      gracePeriodDays: r.schedule.gracePeriodDays,
      graceUntil: r.graceUntil ?? null,
      memberPhone: r.member.phoneNumber,
      memberStatus: r.member.status,
      memberName: r.member.fullName,
      scheduleStatus: r.schedule.status,
    })),
  );
}

function isSchedulable(o: OccurrenceRow): boolean {
  return o.memberStatus === 'ACTIVE' && o.scheduleStatus === 'ACTIVE' && principalOut(o) > 0n;
}

// ---------------------------------------------------------------------------
// 1. Reminder N days before the due date
// ---------------------------------------------------------------------------
registerHandler('DUE_REMINDER_SCAN', async () => {
  const reminders = await getReminders();
  if (!reminders.enabled || !reminders.dueReminderDaysBefore.length) return;

  const today = todayIn();
  const maxAhead = Math.max(...reminders.dueReminderDaysBefore);
  const horizon = addDays(today, maxAhead);

  const rows = await loadOccurrences({
    status: { in: [...OPEN] },
    dueDate: { gte: new Date(`${today}T00:00:00.000Z`), lte: new Date(`${horizon}T00:00:00.000Z`) },
    schedule: { status: 'ACTIVE' },
    member: { status: 'ACTIVE' },
  });

  let queued = 0;
  for (const occ of rows) {
    if (!isSchedulable(occ)) continue;
    if (occ.graceUntil && toCalendarDate(occ.graceUntil) >= today) continue;
    const diff = diffDays(today, toCalendarDate(occ.dueDate));
    if (!reminders.dueReminderDaysBefore.includes(diff)) continue;
    const res = await queueAutomaticSms({
      memberId: occ.memberId,
      messageType: 'DUE_REMINDER',
      vars: {
        member_name: occ.memberName,
        amount: moneyVar(principalOut(occ)),
        due_date: dateVar(toCalendarDate(occ.dueDate)),
      },
      idempotencyKey: `auto:DUE_REMINDER:${occ.id}:${toCalendarDate(occ.dueDate)}:${diff}`,
    });
    if (res?.created) queued += 1;
  }
  logger.info({ queued }, 'due reminder scan finished');
});

// ---------------------------------------------------------------------------
// 2. Due today
// ---------------------------------------------------------------------------
registerHandler('DUE_TODAY_SCAN', async () => {
  const reminders = await getReminders();
  if (!reminders.enabled || !reminders.dueTodayReminder) return;

  const today = todayIn();
  const rows = await loadOccurrences({
    status: { in: [...OPEN] },
    dueDate: new Date(`${today}T00:00:00.000Z`),
    schedule: { status: 'ACTIVE' },
    member: { status: 'ACTIVE' },
  });

  let queued = 0;
  for (const occ of rows) {
    if (!isSchedulable(occ)) continue;
    if (occ.graceUntil && toCalendarDate(occ.graceUntil) >= today) continue;
    const res = await queueAutomaticSms({
      memberId: occ.memberId,
      messageType: 'DUE_TODAY',
      vars: {
        member_name: occ.memberName,
        amount: moneyVar(principalOut(occ)),
        due_date: dateVar(today),
      },
      idempotencyKey: `auto:DUE_TODAY:${occ.id}:${today}`,
    });
    if (res?.created) queued += 1;
  }
  logger.info({ queued }, 'due-today scan finished');
});

// ---------------------------------------------------------------------------
// 3. Penalty calculation (duplicate-safe by DB unique constraint)
// ---------------------------------------------------------------------------
registerHandler('OVERDUE_PENALTY_SCAN', async () => {
  const result = await applyPenaltiesForAllSchedules();

  // Notify members about penalties charged today.
  const reminders = await getReminders();
  if (reminders.enabled && reminders.penaltyNotificationEnabled && result.created > 0) {
    const startOfToday = new Date(`${todayIn()}T00:00:00.000Z`);
    const penalties = await prisma.penalty.findMany({
      where: { createdAt: { gte: startOfToday }, status: { in: ['APPLIED', 'PARTIALLY_WAIVED'] } },
      include: { member: { select: { status: true, fullName: true } }, occurrence: true },
      take: 500,
    });
    for (const p of penalties) {
      if (p.member.status !== 'ACTIVE') continue;
      const occ = p.occurrence;
      if (!occ) continue;
      const outstanding = principalOut(occ as unknown as OccurrenceRow) + penaltyOut(occ as unknown as OccurrenceRow);
      const res = await queueAutomaticSms({
        memberId: p.memberId,
        messageType: 'PENALTY',
        vars: {
          member_name: p.member.fullName,
          penalty_amount: moneyVar(p.amountMinor - p.waivedMinor),
          outstanding_amount: moneyVar(outstanding),
        },
        idempotencyKey: `auto:PENALTY:${p.id}`,
      });
      if (!res?.created) continue;
    }
  }

  logger.info(result, 'penalty scan finished');
});

// ---------------------------------------------------------------------------
// 4. Overdue reminders (repeat until paid, cancelled, paused, archived, or grace active)
// ---------------------------------------------------------------------------
export async function runOverdueSmsScan(today = todayIn()): Promise<{ queued: number }> {
  const reminders = await getReminders();
  if (!reminders.enabled) {
    logger.warn('Overdue SMS scan skipped: reminders.enabled is false');
    return { queued: 0 };
  }
  if (!reminders.overdueReminderEnabled) {
    logger.warn('Overdue SMS scan skipped: overdueReminderEnabled is false');
    return { queued: 0 };
  }

  const rows = await loadOccurrences({
    status: { in: [...OPEN] },
    OR: [
      { dueDate: { lt: new Date(`${today}T00:00:00.000Z`) } },
      { markedOverdueAt: { not: null } },
    ],
    schedule: { status: 'ACTIVE' },
    member: { status: 'ACTIVE' },
  });
  if (!rows.length) {
    logger.debug('Overdue SMS scan: no matching occurrences');
    return { queued: 0 };
  }
  logger.debug({ rowCount: rows.length }, 'Overdue SMS scan: found matching occurrences');

  const intervalDays = Math.max(1, reminders.overdueReminderIntervalDays ?? 1);
  const maxReminders = reminders.overdueMaxReminders ?? null;

  let queued = 0;
  for (const occ of rows) {
    if (!isSchedulable(occ)) {
      logger.debug({ occId: occ.id }, 'Overdue SMS scan: occurrence not schedulable');
      continue;
    }
    const rawOcc = await prisma.scheduleOccurrence.findUnique({ where: { id: occ.id } });
    if (!rawOcc || rawOcc.status === 'PAID' || rawOcc.status === 'CANCELLED') {
      logger.debug({ occId: occ.id, status: rawOcc?.status }, 'Overdue SMS scan: occurrence not active');
      continue;
    }
    if (rawOcc.graceUntil && toCalendarDate(rawOcc.graceUntil) >= today) {
      logger.debug({ occId: occ.id }, 'Overdue SMS scan: grace period active');
      continue;
    }
    if (maxReminders !== null && rawOcc.reminderCount >= maxReminders) {
      logger.debug({ occId: occ.id, reminderCount: rawOcc.reminderCount, maxReminders }, 'Overdue SMS scan: max reminders reached');
      continue;
    }

    // Mutually exclusive: if the occurrence is due today or later, let
    // DUE_TODAY_SCAN handle it. Only process occurrences that are truly
    // overdue (due date strictly before today).
    const dueDate = toCalendarDate(rawOcc.dueDate);
    if (dueDate >= today) {
      logger.debug({ occId: occ.id, dueDate }, 'Overdue SMS scan: due date not yet overdue; DUE_TODAY_SCAN will handle');
      continue;
    }

    const daysOverdue = Math.max(1, diffDays(dueDate, today));
    if (daysOverdue % intervalDays !== 0 && !rawOcc.markedOverdueAt) {
      logger.debug({ occId: occ.id, daysOverdue, intervalDays, markedOverdueAt: rawOcc.markedOverdueAt }, 'Overdue SMS scan: not due per interval');
      continue;
    }

    // Make sure penalties are up to date so the message shows real figures.
    await applyPenaltiesForOccurrence(occ.id);
    const fresh = await prisma.scheduleOccurrence.findUnique({ where: { id: occ.id } });
    if (!fresh || fresh.status === 'PAID' || fresh.status === 'CANCELLED') {
      logger.debug({ occId: occ.id, status: fresh?.status }, 'Overdue SMS scan: occurrence paid/cancelled after penalty update');
      continue;
    }
    const penalty = fresh.penaltyMinor - fresh.waivedMinor - fresh.penaltyPaidMinor;
    const principal = fresh.amountMinor - (fresh.paidMinor - fresh.penaltyPaidMinor);
    const totalOut = (principal > 0n ? principal : 0n) + (penalty > 0n ? penalty : 0n);
    if (totalOut <= 0n) {
      logger.debug({ occId: occ.id, totalOut }, 'Overdue SMS scan: total outstanding is 0');
      continue;
    }

    const res = await queueAutomaticSms({
      memberId: occ.memberId,
      messageType: 'OVERDUE',
      vars: {
        member_name: occ.memberName,
        penalty_amount: moneyVar(penalty > 0n ? penalty : 0n),
        outstanding_amount: moneyVar(totalOut),
        amount: moneyVar(principal > 0n ? principal : 0n),
        due_date: dateVar(toCalendarDate(fresh.dueDate)),
      },
      idempotencyKey: `auto:OVERDUE:${occ.id}:${today}`,
    });
    if (res?.created) {
      queued += 1;
      await prisma.scheduleOccurrence.update({
        where: { id: occ.id },
        data: { reminderCount: { increment: 1 } },
      });
      logger.info({ occId: occ.id, queued }, 'Overdue SMS sent successfully');
    } else {
      logger.warn({ occId: occ.id, res }, 'Overdue SMS skipped or failed to queue');
    }
  }
  logger.info({ queued }, 'overdue scan finished');
  return { queued };
}

registerHandler('OVERDUE_SMS_SCAN', async () => {
  await runOverdueSmsScan();
});

// ---------------------------------------------------------------------------
// 5. One SMS job
// ---------------------------------------------------------------------------
registerHandler('SEND_SMS', async (job: NotificationJob) => {
  const payload = job.payload as { smsLogId?: string };
  if (!payload?.smsLogId) throw new Error('SEND_SMS job is missing smsLogId');
  const status = await processSmsLog(payload.smsLogId);
  // FAILED here means "log not found": nothing to send and nothing to retry,
  // so let the queue mark the job dead instead of backing off and retrying.
  if (status === 'FAILED') {
    throw new DeadJobError(`SMS log ${payload.smsLogId} not found — cannot send, not retrying`);
  }
});

// ---------------------------------------------------------------------------
// 6. Retry failed messages
// ---------------------------------------------------------------------------
registerHandler('RETRY_FAILED_SMS', async () => {
  const { getSmsProviderSettings } = await import('../services/settingsService');
  const provider = await getSmsProviderSettings();
  const failed = await prisma.smsLog.findMany({
    where: { status: 'FAILED', retryCount: { lt: provider.maxRetries ?? 3 } },
    take: 100,
  });
  let requeued = 0;
  for (const log of failed) {
    await prisma.smsLog.update({ where: { id: log.id }, data: { status: 'QUEUED' } });
    const res = await enqueueJob({
      type: 'SEND_SMS',
      runAt: new Date(Date.now() + 30_000),
      payload: { smsLogId: log.id },
      idempotencyKey: `retry-sms:${log.id}:${log.retryCount}`,
      relatedType: 'sms_log',
      relatedId: log.id,
    });
    if (res.created) requeued += 1;
  }
  if (requeued) logger.warn({ requeued }, 'requeued failed SMS messages');
});

// ---------------------------------------------------------------------------
// 7. Keep future installments generated
// ---------------------------------------------------------------------------
registerHandler('GENERATE_OCCURRENCES', async () => {
  const today = todayIn();
  const soon = addDays(today, 7);
  const schedules = await prisma.paymentSchedule.findMany({
    where: { status: 'ACTIVE', recurrenceType: { not: 'ONE_TIME' } },
    select: { id: true },
  });
  let created = 0;
  for (const s of schedules) {
    const res = await ensureOccurrences(s.id, OCCURRENCE_HORIZON_DAYS);
    created += res.created;
  }
  void soon;
  logger.info({ schedules: schedules.length, created }, 'occurrence generation finished');
});

// ---------------------------------------------------------------------------
// 8. Daily rollover at local midnight
// ---------------------------------------------------------------------------
registerHandler('DAILY_ROLLOVER', async () => {
  const today = todayIn();
  const schedules = await prisma.paymentSchedule.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true, recurrenceType: true },
  });

  let completed = 0;
  for (const s of schedules) {
    await withTransaction(async (tx) => {
      await refreshScheduleDueDates(tx, s.id);
      const open = await tx.scheduleOccurrence.count({
        where: { scheduleId: s.id, status: { in: [...OPEN] } },
      });
      if (open === 0) {
        if (s.recurrenceType === 'ONE_TIME') {
          await tx.paymentSchedule.update({
            where: { id: s.id },
            data: { status: 'COMPLETED', completedAt: new Date(), nextDueDate: null },
          });
          completed += 1;
        } else {
          await ensureOccurrences(s.id, OCCURRENCE_HORIZON_DAYS, tx);
        }
      } else {
        await ensureOccurrences(s.id, OCCURRENCE_HORIZON_DAYS, tx);
      }
    });
  }

  // Cancel reminder jobs that belong to installments already paid.
  const paidOccurrences = await prisma.scheduleOccurrence.findMany({
    where: { status: 'PAID' },
    select: { id: true },
    take: 1000,
  });
  if (paidOccurrences.length) {
    await prisma.notificationJob.updateMany({
      where: {
        relatedType: 'occurrence',
        relatedId: { in: paidOccurrences.map((o) => o.id) },
        status: { in: ['PENDING', 'RUNNING'] },
      },
      data: { status: 'CANCELLED' },
    });
  }

  logger.info({ schedules: schedules.length, completed }, 'daily rollover finished');
});
