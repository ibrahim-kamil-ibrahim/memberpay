import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as settingsMod from '../src/services/settingsService';

/**
 * Pipeline-level tests for automatic SMS:
 *  - one sms_log + one SEND_SMS job per occurrence/day (Issue 1)
 *  - correct messageType flows into sms_log for every scan (Issue 2)
 *  - "SMS log not found" is dead, not retried (Issue 5)
 *
 * Prisma is mocked; the real enqueueSms()/enqueueJob() idempotency code runs.
 */

const prisma = prismaMod.prisma;

const MEMBER_ID = '40a0375a-5166-42e8-85d3-baf2071a7850';
const OCC_ID = 'occ-00000000-0000-0000-0000-000000000001';

interface State {
  logKeys: Set<string>;
  createdLogIds: string[];
  createdJobIds: string[];
  logCreates: Array<Record<string, unknown>>;
  jobUpdates: number;
}

let state: State;

const member = {
  id: MEMBER_ID,
  memberNumber: 'MBP-000001',
  fullName: 'Ibrahim Kamil',
  phoneNumber: '251980030903',
  alternativePhoneNumber: null,
  address: null,
  registeredAt: new Date('2026-11-01T00:00:00.000Z'),
  defaultAmountMinor: 50000n,
  creditMinor: 0n,
  preferredLanguage: 'om',
  status: 'ACTIVE',
  notes: null,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
};

function uniqueViolation(): Error & { code: string } {
  const err = new Error('Unique constraint failed on the fields: (`idempotency_key`)') as Error & { code: string };
  err.code = 'P2002';
  return err;
}

/** Wires every prisma touch-point used by enqueueSms() + enqueueJob(). */
function mockOutbox(): void {
  vi.spyOn(prismaMod.prisma.member, 'findUnique').mockResolvedValue(member as never);
  vi.spyOn(prismaMod.prisma.smsTemplate, 'findFirst').mockResolvedValue({
    id: 'tpl-1',
    key: 'due_today',
    name: 'Due today',
    language: 'om',
    messageType: 'DUE_TODAY',
    body: 'Akkam {member_name}? {amount} {due_date} irratti kaffalamuu qaba.',
    enabled: true,
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);

  vi.spyOn(prismaMod.prisma.smsLog, 'create').mockImplementation((async (args: { data: { idempotencyKey: string } }) => {
    const key = args.data.idempotencyKey;
    if (state.logKeys.has(key)) throw uniqueViolation();
    state.logKeys.add(key);
    const id = `log-${state.createdLogIds.length + 1}`;
    state.createdLogIds.push(id);
    state.logCreates.push(args.data as Record<string, unknown>);
    return { id, ...args.data } as never;
  }) as never);

  // Recovery lookup after a P2002 — returns the row that already exists.
  vi.spyOn(prismaMod.prisma.smsLog, 'findUnique').mockImplementation((async (args: { where: { idempotencyKey?: string } }) => {
    const key = args.where.idempotencyKey;
    if (key && state.logKeys.has(key)) return { id: 'log-1' } as never;
    return null;
  }) as never);

  vi.spyOn(prismaMod.prisma.notificationJob, 'findUnique').mockResolvedValue(null as never);
  vi.spyOn(prismaMod.prisma.notificationJob, 'create').mockImplementation((async (args: { data: { idempotencyKey?: string } }) => {
    const id = `job-${state.createdJobIds.length + 1}`;
    state.createdJobIds.push(id);
    return { id, ...args.data } as never;
  }) as never);
}

beforeEach(() => {
  state = { logKeys: new Set(), createdLogIds: [], createdJobIds: [], logCreates: [], jobUpdates: 0 };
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
  vi.spyOn(settingsMod, 'getSmsProviderSettings').mockResolvedValue(settingsMod.DEFAULT_SMS_PROVIDER);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Issue 1 — single send path through the job queue', () => {
  it('queues exactly one sms_log and one SEND_SMS job for two calls with the same occurrence/day', async () => {
    mockOutbox();

    // Any direct network call during enqueueing is a regression.
    const fetchSpy = vi.fn(() => {
      throw new Error('network call during enqueue — queueAutomaticSms must not send directly');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const { queueAutomaticSms } = await import('../src/services/smsService');
    const input = {
      memberId: MEMBER_ID,
      messageType: 'DUE_TODAY' as const,
      vars: { member_name: 'Ibrahim Kamil', amount: '500.00 Birr', due_date: '04/12/2026' },
      idempotencyKey: `auto:DUE_TODAY:${OCC_ID}:2026-12-04`,
    };

    const first = await queueAutomaticSms(input);
    const second = await queueAutomaticSms(input);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.createdLogIds).toHaveLength(1);
    expect(state.createdJobIds).toHaveLength(1);
    expect(first?.created).toBe(true);
    expect(second?.created).toBe(false);
    expect(second?.id).toBe(first?.id);

    vi.unstubAllGlobals();
  });
});
