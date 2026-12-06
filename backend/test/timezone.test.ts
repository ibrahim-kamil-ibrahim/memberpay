import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as queueMod from '../src/queue';
import * as settingsMod from '../src/services/settingsService';

/**
 * Issue 7 — Render runs in UTC, but every calendar decision (which day is
 * "today", which local hour an idempotency key belongs to) must be made in
 * APP_TIMEZONE (Africa/Addis_Ababa, UTC+3, no DST).
 *
 * Fixed clocks only: 2026-12-05T21:30:00Z is 2026-12-06 00:30 in Addis.
 */

function setClock(iso: string): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Issue 7 — date/time helpers use APP_TIMEZONE', () => {
  it('at 2026-12-05T21:30:00Z "today" is 2026-12-06 (Addis is already past midnight)', async () => {
    setClock('2026-12-05T21:30:00.000Z');
    const { todayIn, hourIn } = await import('../src/lib/dates');

    expect(todayIn()).toBe('2026-12-06');
    expect(hourIn()).toBe(0); // 00:30 local
    // Sanity: the server's UTC view is still the previous day/hour, which is
    // exactly what must NOT be used for calendar decisions.
    expect(new Date().toISOString().slice(0, 10)).toBe('2026-12-05');
    expect(new Date().getUTCHours()).toBe(21);
  });

  it('stays on the local day right up to 20:59 UTC (23:59 Addis)', async () => {
    setClock('2026-12-06T20:59:59.000Z');
    const { todayIn, hourIn } = await import('../src/lib/dates');
    expect(todayIn()).toBe('2026-12-06');
    expect(hourIn()).toBe(23);
  });

  it('rolls to the next local day at 21:00 UTC (00:00 Addis)', async () => {
    setClock('2026-12-06T21:00:00.000Z');
    const { todayIn, hourIn } = await import('../src/lib/dates');
    expect(todayIn()).toBe('2026-12-07');
    expect(hourIn()).toBe(0);
  });
});

describe('Issue 7 — scheduler idempotency keys are built in APP_TIMEZONE', () => {
  it('the retry-sweep key uses the local hour, not the server UTC hour', async () => {
    setClock('2026-12-05T21:30:00.000Z'); // 00:30 on 2026-12-06 in Addis

    vi.spyOn(settingsMod, 'getReminders').mockResolvedValue({
      enabled: true,
      dueReminderDaysBefore: [1],
      dueTodayReminder: true,
      overdueReminderEnabled: true,
      overdueReminderIntervalDays: 1,
      overdueReminderHour: 9,
      overdueMaxReminders: null,
      overdueReminderDaysAfter: [1, 2],
      penaltyNotificationEnabled: true,
      confirmationSmsEnabled: true,
      scheduleChangeSmsEnabled: false,
      quietHoursStart: 21,
      quietHoursEnd: 7,
    });
    const enqueueSpy = vi.spyOn(queueMod, 'enqueueJob').mockResolvedValue({ id: 'job-1', created: true });

    const { ensureScanJobs } = await import('../src/jobs/scheduler');
    await ensureScanJobs(); // no argument: uses todayIn()

    const retryCall = enqueueSpy.mock.calls.find((c) => c[0].type === 'RETRY_FAILED_SMS');
    expect(retryCall).toBeDefined();
    // Local date + local hour. The old code produced
    // "job:RETRY_FAILED_SMS:2026-12-06:21" (UTC hour 21) here.
    expect(retryCall![0].idempotencyKey).toBe('job:RETRY_FAILED_SMS:2026-12-06:0');

    // Scan jobs carry the local date too.
    const scanCall = enqueueSpy.mock.calls.find((c) => c[0].type === 'DUE_TODAY_SCAN');
    expect(scanCall![0].idempotencyKey).toBe('job:DUE_TODAY_SCAN:2026-12-06:7');
    expect(scanCall![0].payload).toEqual({ date: '2026-12-06' });
  });
});
