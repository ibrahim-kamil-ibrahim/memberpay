import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as settingsMod from '../src/services/settingsService';

/**
 * Issue 6 — applyPenaltiesForOccurrence() must be idempotent and race-safe.
 *
 * The 06:15 penalty scan and the overdue SMS scan both call it for the same
 * occurrence on the same day. These tests run it twice (same-day idempotency)
 * and simulate a concurrent commit between the row read and the write
 * (lost-update race), against an in-memory Prisma double.
 */

const prisma = prismaMod.prisma;

const OCC_ID = 'occ-00000000-0000-0000-0000-000000000001';

interface PenaltyRow {
  occurrenceId: string;
  penaltyDate: Date;
  amountMinor: bigint;
  waivedMinor: bigint;
  daysOverdue: number;
}

let occ: Record<string, unknown> & {
  penaltyMinor: bigint;
  schedule: { gracePeriodDays: number };
};
let rows: PenaltyRow[];
let updates: Array<Record<string, unknown>>;
/** Fires once, inside the first penalty.create — simulates the other scan committing first. */
let onFirstCreate: (() => void) | null;

function uniqueViolation(): Error & { code: string } {
  const err = new Error('Unique constraint failed on the fields: (`occurrence_id`,`penalty_date`)') as Error & { code: string };
  err.code = 'P2002';
  return err;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // 2026-12-06 10:00 UTC = 13:00 Africa/Addis_Ababa -> "today" is 2026-12-06.
  vi.setSystemTime(new Date('2026-12-06T10:00:00.000Z'));

  rows = [];
  updates = [];
  onFirstCreate = null;
  occ = {
    id: OCC_ID,
    scheduleId: 'sched-1',
    memberId: 'mem-1',
    dueDate: new Date('2026-12-01T00:00:00.000Z'),
    amountMinor: 50000n,
    paidMinor: 0n,
    penaltyMinor: 0n,
    waivedMinor: 0n,
    penaltyPaidMinor: 0n,
    status: 'OPEN',
    graceUntil: null,
    gracePausedDays: 0,
    schedule: { gracePeriodDays: 0 },
  };

  vi.spyOn(settingsMod, 'getPenaltySettings').mockResolvedValue({ enabled: true, graceResumeMode: 'resume' });

  vi.spyOn(prisma.scheduleOccurrence, 'findUnique').mockImplementation((async (args: { where: { id: string } }) =>
    args.where.id === OCC_ID ? ({ ...occ } as never) : null) as never);

  vi.spyOn(prisma.penaltyRule, 'findFirst').mockResolvedValue({
    id: 'rule-1',
    name: 'Fixed Daily',
    method: 'FIXED_DAILY',
    enabled: true,
    isDefault: true,
    gracePeriodDays: 0,
    maxPenaltyMinor: null,
    penaltyStartDate: null,
    frequency: 'DAILY',
    params: { dailyAmountMinor: '1000' },
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    version: 1,
  } as never);

  // applyPenaltiesForOccurrence() also bumps the rule's usage counter
  // (increment-only, same lost-update reasoning as the occurrence write).
  vi.spyOn(prisma.penaltyRule, 'update').mockImplementation((async () => ({ id: 'rule-1' })) as never);

  vi.spyOn(prisma.penalty, 'findMany').mockImplementation((async (args: { where: { occurrenceId: string } }) =>
    rows.filter((r) => r.occurrenceId === args.where.occurrenceId)) as never);

  vi.spyOn(prisma.penalty, 'create').mockImplementation((async (args: { data: Record<string, never> & { penaltyDate: Date; amountMinor: bigint } }) => {
    const d = args.data;
    const duplicate = rows.some(
      (r) => r.occurrenceId === d.occurrenceId && r.penaltyDate.getTime() === d.penaltyDate.getTime(),
    );
    if (duplicate) throw uniqueViolation(); // unique (occurrence_id, penalty_date)
    if (onFirstCreate) {
      const fn = onFirstCreate;
      onFirstCreate = null;
      fn(); // the concurrent scan commits its penalty rows right here
    }
    const row: PenaltyRow = {
      occurrenceId: d.occurrenceId,
      penaltyDate: d.penaltyDate,
      amountMinor: d.amountMinor,
      waivedMinor: 0n,
      daysOverdue: (d as { daysOverdue: number }).daysOverdue,
    };
    rows.push(row);
    return { id: `pen-${rows.length}`, ...d };
  }) as never);

  vi.spyOn(prisma.scheduleOccurrence, 'update').mockImplementation((async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    updates.push(args.data);
    const data = args.data;
    if (data.penaltyMinor && typeof data.penaltyMinor === 'object' && 'increment' in (data.penaltyMinor as object)) {
      occ.penaltyMinor += (data.penaltyMinor as { increment: bigint }).increment;
    } else if (typeof data.penaltyMinor === 'bigint') {
      occ.penaltyMinor = data.penaltyMinor;
    }
    return { ...occ } as never;
  }) as never);

  // withTransaction(fn) -> run against the same (mocked) client.
  vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: (c: typeof prisma) => Promise<unknown>) => fn(prisma)) as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const snapshot = () => rows.map((r) => `${r.penaltyDate.toISOString()}:${r.amountMinor}`);

describe('Issue 6 — penalty application is idempotent', () => {
  it('calling twice on the same day yields the same penalty rows and the same total', async () => {
    const { applyPenaltiesForOccurrence } = await import('../src/services/penaltyService');

    const first = await applyPenaltiesForOccurrence(OCC_ID);
    // due 2026-12-01, today 2026-12-06, no grace, 1000/day => 5 days = 5000
    expect(first.created).toBe(5);
    expect(first.amounts).toBe(5000n);
    expect(occ.penaltyMinor).toBe(5000n);
    const afterFirst = snapshot();

    const second = await applyPenaltiesForOccurrence(OCC_ID);
    expect(second.created).toBe(0);
    expect(second.amounts).toBe(0n);
    expect(snapshot()).toEqual(afterFirst); // no new or changed rows
    expect(occ.penaltyMinor).toBe(5000n); // total unchanged
    expect(updates).toHaveLength(1); // second call performs no write at all
  });

  it('does not lose a concurrent penalty commit (increment, not absolute write)', async () => {
    const { applyPenaltiesForOccurrence } = await import('../src/services/penaltyService');

    // Another writer (e.g. the other scan) commits 1000 after we read the
    // occurrence row but before we write it back.
    onFirstCreate = () => {
      occ.penaltyMinor += 1000n;
    };

    const res = await applyPenaltiesForOccurrence(OCC_ID);

    expect(res.created).toBe(5);
    expect(res.amounts).toBe(5000n);
    // Our 5000 plus the concurrent 1000 must both survive. An absolute write
    // of the stale read + 5000 would report 5000 and silently drop 1000.
    expect(occ.penaltyMinor).toBe(6000n);
    expect(updates).toHaveLength(1);
    expect(updates[0].penaltyMinor).toEqual({ increment: 5000n });
  });
});
