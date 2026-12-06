import { addDays, hourIn, localWallTimeToUtc, todayIn } from '../lib/dates';
import { enqueueJob } from '../queue';
import { logger } from '../lib/logger';
import { getReminders } from '../services/settingsService';

/**
 * Registers the recurring background scans.
 *
 * Every job carries an idempotency key of the form `job:<TYPE>:<local date>`,
 * so registering twice on the same day (server restart, worker crash, dual
 * workers) can never create duplicates.
 */
export async function ensureScanJobs(referenceDate = todayIn()): Promise<{ created: number }> {
  let created = 0;
  const dates = [referenceDate, addDays(referenceDate, 1)];
  const reminders = await getReminders();
  const smsHour = Math.min(23, Math.max(0, reminders.overdueReminderHour ?? 9));

  for (const date of dates) {
    const plan: Array<{ type: Parameters<typeof enqueueJob>[0]['type']; hour: number; minute: number }> = [
      { type: 'DAILY_ROLLOVER', hour: 0, minute: 5 },
      { type: 'GENERATE_OCCURRENCES', hour: 4, minute: 30 },
      { type: 'DUE_REMINDER_SCAN', hour: 6, minute: 0 },
      { type: 'DUE_TODAY_SCAN', hour: 7, minute: 0 },
      { type: 'OVERDUE_PENALTY_SCAN', hour: 6, minute: 15 },
      { type: 'OVERDUE_SMS_SCAN', hour: smsHour, minute: 0 },
    ];
    for (const item of plan) {
      const res = await enqueueJob({
        type: item.type,
        runAt: localWallTimeToUtc(date, item.hour, item.minute),
        payload: { date },
        idempotencyKey: `job:${item.type}:${date}:${item.hour}`,
        relatedType: 'scan',
        relatedId: date,
        maxAttempts: 10,
      });
      if (res.created) created += 1;
    }
  }

  // Hourly retry sweep for the current hour. The date and the hour must both
  // come from the app timezone — mixing todayIn() with the server's UTC
  // getHours() produced keys like "2026-12-06:21" at 00:30 Addis time.
  const hourKey = `${referenceDate}:${hourIn()}`;
  const retry = await enqueueJob({
    type: 'RETRY_FAILED_SMS',
    runAt: new Date(Date.now() + 30_000),
    idempotencyKey: `job:RETRY_FAILED_SMS:${hourKey}`,
    relatedType: 'scan',
    relatedId: referenceDate,
    maxAttempts: 3,
  });
  if (retry.created) created += 1;

  if (created) logger.info({ created, referenceDate }, 'background scan jobs scheduled');
  return { created };
}
