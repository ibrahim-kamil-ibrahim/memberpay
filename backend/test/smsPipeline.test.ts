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

describe('Issue 2 — automatic SMS keeps its real SmsType', () => {
  it.each(['DUE_REMINDER', 'DUE_TODAY', 'OVERDUE', 'PENALTY'] as const)(
    'stores messageType %s on the sms_log row',
    async (messageType) => {
      mockOutbox();
      const { queueAutomaticSms } = await import('../src/services/smsService');
      await queueAutomaticSms({
        memberId: MEMBER_ID,
        messageType,
        vars: { member_name: 'Ibrahim Kamil', amount: '500.00 Birr', due_date: '04/12/2026' },
        idempotencyKey: `auto:${messageType}:${OCC_ID}:2026-12-04`,
      });
      expect(state.logCreates).toHaveLength(1);
      expect(state.logCreates[0].messageType).toBe(messageType);
      expect(state.logCreates[0].idempotencyKey).toContain(`auto:${messageType}:`);
    },
  );

  it('runOverdueSmsScan queues an OVERDUE-typed sms_log', async () => {
    mockOutbox();
    const penaltyMod = await import('../src/services/penaltyService');
    vi.spyOn(penaltyMod, 'applyPenaltiesForOccurrence').mockResolvedValue({ created: 0, amounts: 0n });

    const occurrence = {
      id: OCC_ID,
      scheduleId: 'sched-1',
      memberId: MEMBER_ID,
      sequence: 1,
      dueDate: new Date('2026-12-01T00:00:00.000Z'),
      amountMinor: 50000n,
      paidMinor: 0n,
      penaltyMinor: 0n,
      waivedMinor: 0n,
      penaltyPaidMinor: 0n,
      status: 'OPEN',
      markedOverdueAt: null,
      graceUntil: null,
      graceReason: null,
      gracePausedDays: 0,
      reminderCount: 0,
      closedAt: null,
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      schedule: { status: 'ACTIVE', gracePeriodDays: 0 },
      member: { phoneNumber: '251980030903', status: 'ACTIVE', fullName: 'Ibrahim Kamil' },
    };

    vi.spyOn(prisma.scheduleOccurrence, 'findMany').mockResolvedValue([occurrence] as never);
    vi.spyOn(prisma.scheduleOccurrence, 'findUnique').mockResolvedValue(occurrence as never);
    vi.spyOn(prisma.scheduleOccurrence, 'update').mockResolvedValue(occurrence as never);

    const { runOverdueSmsScan } = await import('../src/jobs/handlers');
    const res = await runOverdueSmsScan('2026-12-05');

    expect(res.queued).toBe(1);
    expect(state.logCreates).toHaveLength(1);
    expect(state.logCreates[0].messageType).toBe('OVERDUE');
    expect(state.logCreates[0].idempotencyKey).toBe(`auto:OVERDUE:${OCC_ID}:2026-12-05`);
  });
});

describe('Issue 3 — non-delivering adapters produce SIMULATED, never SENT', () => {
  const queuedLog = {
    id: 'log-1',
    memberId: null,
    recipient: '251980030903',
    message: 'Test',
    messageType: 'MANUAL',
    status: 'QUEUED',
    provider: 'console',
    providerMessageId: null,
    retryCount: 0,
    maxRetries: 3,
    errorMessage: null,
    idempotencyKey: 'manual:test:1',
    encoded: 'GSM7',
    parts: 1,
    scheduledAt: new Date(),
    sentAt: null,
    deliveredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  async function runProcessSmsLog(delivers: boolean): Promise<{ status: string; updateArgs: Record<string, unknown> }> {
    const smsMod = await import('../src/services/smsService');
    const smsIndex = await import('../src/sms');
    vi.spyOn(prisma.smsLog, 'findUnique').mockResolvedValue(queuedLog as never);
    const updateSpy = vi.spyOn(prisma.smsLog, 'update').mockResolvedValue(queuedLog as never);
    vi.spyOn(smsIndex, 'getAdapter').mockResolvedValue({
      name: delivers ? 'geezsms' : 'console',
      delivers,
      send: vi.fn().mockResolvedValue({ success: true, providerMessageId: undefined }),
    } as never);

    const status = await smsMod.processSmsLog('log-1');
    return { status, updateArgs: updateSpy.mock.calls[0][0].data as Record<string, unknown> };
  }

  it('stores SIMULATED with deliveredAt null for the console adapter', async () => {
    const { status, updateArgs } = await runProcessSmsLog(false);
    expect(status).toBe('SIMULATED');
    expect(updateArgs.status).toBe('SIMULATED');
    expect(updateArgs.deliveredAt).toBeNull();
    expect(updateArgs.sentAt).toBeInstanceOf(Date);
  });

  it('stores SENT for a live provider', async () => {
    const { status, updateArgs } = await runProcessSmsLog(true);
    expect(status).toBe('SENT');
    expect(updateArgs.status).toBe('SENT');
    expect(updateArgs.deliveredAt).toBeNull();
  });

  it('keeps SIMULATED out of the delivered-rate denominator', async () => {
    const smsMod = await import('../src/services/smsService');
    vi.spyOn(prisma.smsLog, 'count').mockResolvedValue(10);
    vi.spyOn(prisma.smsLog, 'groupBy').mockImplementation((async (args: { by: string[] }) => {
      if (args.by.includes('status')) {
        return [
          { status: 'SENT', _count: 4 },
          { status: 'SIMULATED', _count: 6 },
        ] as never;
      }
      return [{ messageType: 'MANUAL', _count: 10 }] as never;
    }) as never);

    const stats = await smsMod.getSmsStats();
    expect(stats.byStatus.SIMULATED).toBe(6);
    // 4 sent / (10 total - 6 simulated) = 100%, not 40%.
    expect(stats.deliveredRate).toBe(100);
  });
});

describe('Issue 5 — missing sms_log is a dead end, not a crash', () => {
  it('processSmsLog returns FAILED without updating or requeueing', async () => {
    const smsMod = await import('../src/services/smsService');
    vi.spyOn(prisma.smsLog, 'findUnique').mockResolvedValue(null as never);
    const updateSpy = vi.spyOn(prisma.smsLog, 'update');
    const enqueueSpy = vi.spyOn(await import('../src/queue'), 'enqueueJob');

    const status = await smsMod.processSmsLog('does-not-exist');

    expect(status).toBe('FAILED'); // resolved, not thrown
    expect(updateSpy).not.toHaveBeenCalled(); // no P2025
    expect(enqueueSpy).not.toHaveBeenCalled(); // no retry scheduled
  });

  it('a SEND_SMS job for a missing log is marked FAILED with no requeue', async () => {
    const smsMod = await import('../src/services/smsService');
    const queueMod = await import('../src/queue');
    vi.spyOn(prisma.smsLog, 'findUnique').mockResolvedValue(null as never);
    const jobUpdateSpy = vi.spyOn(prisma.notificationJob, 'update');

    // The registered SEND_SMS handler lives in handlers.ts — drive it through
    // runDueJobs() with a claimed job whose payload points at a missing log.
    await import('../src/jobs/handlers');
    vi.spyOn(prisma.notificationJob, 'findUnique').mockResolvedValue(null as never);
    vi.spyOn(queueMod, 'reclaimStaleJobs').mockResolvedValue(0);
    vi.spyOn(prisma, '$queryRaw' as never).mockResolvedValue([
      {
        id: 'job-1',
        type: 'SEND_SMS',
        payload: { smsLogId: 'does-not-exist' },
        status: 'RUNNING',
        attempts: 1,
        maxAttempts: 5,
        runAt: new Date(),
        lockedAt: new Date(),
        lockedBy: 'test',
        idempotencyKey: null,
        relatedType: null,
        relatedId: null,
        lastError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        completedAt: null,
      },
    ] as never);

    const res = await queueMod.runDueJobs(10);

    expect(res.failed).toBe(1);
    // Dead job: status FAILED directly, never back to PENDING for a retry.
    const update = jobUpdateSpy.mock.calls.find((c) => c[0]?.where?.id === 'job-1');
    expect(update?.[0].data.status).toBe('FAILED');
    expect(update?.[0].data.runAt).toBeUndefined();
  });
});

describe('Issue 8 — provider failure health signal', () => {
  const liveLog = {
    id: 'log-1',
    memberId: null,
    recipient: '251980030903',
    message: 'Test',
    messageType: 'MANUAL',
    status: 'QUEUED',
    provider: null,
    providerMessageId: null,
    retryCount: 0,
    maxRetries: 3,
    errorMessage: null,
    idempotencyKey: 'manual:test:1',
    encoded: 'GSM7',
    parts: 1,
    scheduledAt: new Date(),
    sentAt: null,
    deliveredAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('logs a loud error at the threshold and recovers on the next success', async () => {
    const health = await import('../src/sms/providerHealth');
    health.resetProviderHealth();
    const { logger } = await import('../src/lib/logger');
    const errorSpy = vi.spyOn(logger, 'error');

    const smsMod = await import('../src/services/smsService');
    const smsIndex = await import('../src/sms');
    const queueMod = await import('../src/queue');
    vi.spyOn(queueMod, 'enqueueJob').mockResolvedValue({ id: 'job-x', created: true });
    vi.spyOn(prisma.smsLog, 'findUnique').mockResolvedValue(liveLog as never);
    vi.spyOn(prisma.smsLog, 'update').mockResolvedValue(liveLog as never);
    vi.spyOn(smsIndex, 'getAdapter').mockResolvedValue({
      name: 'geezsms',
      delivers: true,
      send: vi.fn().mockResolvedValue({ success: false, error: 'Insufficient balance' }),
    } as never);

    for (let i = 0; i < 5; i++) {
      await expect(smsMod.processSmsLog('log-1')).rejects.toThrow('Insufficient balance');
    }

    const loud = errorSpy.mock.calls.filter((c) => String(c[1]).includes('possible token balance or provider problem'));
    expect(loud).toHaveLength(1); // exactly at the threshold (default 5)

    const h = await health.getProviderHealth();
    expect(h.consecutiveFailures).toBe(5);
    expect(h.lastError).toBe('Insufficient balance');
    expect(h.lastSuccessAt).toBeNull();

    // A success resets the streak and stamps lastSuccessAt.
    vi.spyOn(smsIndex, 'getAdapter').mockResolvedValue({
      name: 'geezsms',
      delivers: true,
      send: vi.fn().mockResolvedValue({ success: true }),
    } as never);
    await expect(smsMod.processSmsLog('log-1')).resolves.toBe('SENT');

    const after = await health.getProviderHealth();
    expect(after.consecutiveFailures).toBe(0);
    expect(after.lastError).toBeNull();
    expect(after.lastSuccessAt).toBeInstanceOf(Date);
    errorSpy.mockRestore();
  });

  it('derives the streak from recent sms_logs when the process has not sent yet', async () => {
    const health = await import('../src/sms/providerHealth');
    health.resetProviderHealth(); // models a fresh restart

    vi.spyOn(prisma.smsLog, 'findMany').mockResolvedValue([
      { status: 'FAILED', provider: 'geezsms', errorMessage: 'Insufficient balance', sentAt: new Date('2026-12-06T08:00:00.000Z'), createdAt: new Date('2026-12-06T08:00:00.000Z') },
      { status: 'FAILED', provider: null, errorMessage: 'Request timeout', sentAt: null, createdAt: new Date('2026-12-06T07:00:00.000Z') },
      { status: 'SENT', provider: 'geezsms', errorMessage: null, sentAt: new Date('2026-12-06T06:00:00.000Z'), createdAt: new Date('2026-12-06T06:00:00.000Z') },
      { status: 'SENT', provider: 'geezsms', errorMessage: null, sentAt: new Date('2026-12-06T05:00:00.000Z'), createdAt: new Date('2026-12-06T05:00:00.000Z') },
    ] as never);

    const h = await health.getProviderHealth();
    expect(h.consecutiveFailures).toBe(2); // streak of failures before the newest success
    expect(h.lastError).toBe('Insufficient balance');
    expect(h.lastSuccessAt).toEqual(new Date('2026-12-06T06:00:00.000Z'));
  });

  it('exposes providerHealth in GET /sms/stats', async () => {
    const health = await import('../src/sms/providerHealth');
    health.resetProviderHealth();
    const smsMod = await import('../src/services/smsService');
    vi.spyOn(prisma.smsLog, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.smsLog, 'groupBy').mockResolvedValue([] as never);
    vi.spyOn(prisma.smsLog, 'findMany').mockResolvedValue([] as never);

    const stats = await smsMod.getSmsStats();
    expect(stats.providerHealth).toEqual({
      consecutiveFailures: 0,
      lastError: null,
      lastSuccessAt: null,
    });
  });
});
