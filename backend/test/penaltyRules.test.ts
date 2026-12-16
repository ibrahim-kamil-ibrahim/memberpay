import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as settingsMod from '../src/services/settingsService';

/**
 * Phase 1 — flexible penalty management:
 *  - strict tier validation (overlap / gaps / day-1 start / positive amounts)
 *  - preview calculations (inline rule, occurrence with history, cap clamp)
 *  - per-schedule rule assignment with correct fallback semantics
 *  - activate / deactivate / archive-vs-delete lifecycle with audit logs
 *
 * Everything runs against an in-memory Prisma double (no real DB writes).
 */

const prisma = prismaMod.prisma;

const RULE_UUID = '11111111-1111-4111-8111-111111111111';
const OTHER_RULE_UUID = '22222222-2222-4222-8222-222222222222';
const OCC_ID = '00000000-0000-4000-8000-000000000001';

const ctx = { adminId: 'admin-1', ip: '127.0.0.1', userAgent: 'test' };

function baseRule(overrides: Record<string, unknown> = {}) {
  return {
    id: RULE_UUID,
    name: 'Tiered daily',
    method: 'CUSTOM_RULE',
    enabled: true,
    isDefault: true,
    gracePeriodDays: 0,
    maxPenaltyMinor: null,
    penaltyStartDate: null,
    frequency: 'DAILY',
    params: {
      rules: [
        { fromDay: 1, toDay: 5, amountMinor: '1000' },
        { fromDay: 6, toDay: null, amountMinor: '2000' },
      ],
    },
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    version: 1,
    notes: null,
    deletedAt: null,
    usageCount: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

let audits: Array<Record<string, unknown>>;

beforeEach(() => {
  audits = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T10:00:00.000Z')); // "today" = 2026-12-06 (Addis)

  vi.spyOn(settingsMod, 'getPenaltySettings').mockResolvedValue({ enabled: true, graceResumeMode: 'resume' });
  vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: (c: typeof prisma) => Promise<unknown>) => fn(prisma)) as never);
  vi.spyOn(prisma.auditLog, 'create').mockImplementation((async (args: { data: Record<string, unknown> }) => {
    audits.push(args.data as never);
    return { id: `audit-${audits.length}` } as never;
  }) as never);
  vi.spyOn(prisma.penaltyRule, 'count').mockResolvedValue(0 as never);
  vi.spyOn(prisma.paymentSchedule, 'count').mockResolvedValue(0 as never);
  vi.spyOn(prisma.paymentSchedule, 'groupBy').mockResolvedValue([] as never);
  vi.spyOn(prisma.penaltyRule, 'create').mockImplementation((async (args: { data: Record<string, unknown> }) =>
    ({ ...baseRule(), ...args.data }) as never) as never);
  vi.spyOn(prisma.penaltyRule, 'update').mockImplementation((async (args: { data: Record<string, unknown> }) =>
    ({ ...baseRule(), ...args.data }) as never) as never);
  vi.spyOn(prisma.penaltyRule, 'delete').mockResolvedValue(baseRule() as never);
  vi.spyOn(prisma.penaltyRule, 'findFirst').mockResolvedValue(baseRule() as never);
  vi.spyOn(prisma.penaltyRule, 'findUnique').mockResolvedValue(baseRule() as never);
  vi.spyOn(prisma.paymentSchedule, 'updateMany').mockResolvedValue({ count: 0 } as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe('Phase 1 — penalty rule validation', () => {
  it('rejects overlapping tiers', async () => {
    const { createPenaltyRule } = await import('../src/services/penaltyService');
    await expect(
      createPenaltyRule(
        {
          name: 'Bad',
          method: 'CUSTOM_RULE',
          params: {
            rules: [
              { fromDay: 1, toDay: 5, amountMinor: '1000' },
              { fromDay: 4, toDay: 10, amountMinor: '500' },
            ],
          },
        },
        ctx,
      ),
    ).rejects.toThrow(/overlaps/i);
  });

  it('rejects gaps between tiers', async () => {
    const { createPenaltyRule } = await import('../src/services/penaltyService');
    await expect(
      createPenaltyRule(
        {
          name: 'Bad',
          method: 'CUSTOM_RULE',
          params: {
            rules: [
              { fromDay: 1, toDay: 3, amountMinor: '1000' },
              { fromDay: 6, toDay: 10, amountMinor: '500' },
            ],
          },
        },
        ctx,
      ),
    ).rejects.toThrow(/missing penalty days/i);
  });

  it('rejects tiers that do not start at day 1', async () => {
    const { createPenaltyRule } = await import('../src/services/penaltyService');
    await expect(
      createPenaltyRule(
        {
          name: 'Bad',
          method: 'CUSTOM_RULE',
          params: { rules: [{ fromDay: 2, toDay: 5, amountMinor: '1000' }] },
        },
        ctx,
      ),
    ).rejects.toThrow(/must start at day 1/i);
  });

  it('rejects zero or missing amounts', async () => {
    const { createPenaltyRule } = await import('../src/services/penaltyService');
    await expect(
      createPenaltyRule({ name: 'Bad', method: 'FIXED_DAILY', params: { dailyAmountMinor: '0' } }, ctx),
    ).rejects.toThrow(/positive integer/i);
    await expect(createPenaltyRule({ name: 'Bad', method: 'FIXED_DAILY', params: {} }, ctx)).rejects.toThrow(
      /dailyAmountMinor is required/i,
    );
    await expect(
      createPenaltyRule(
        {
          name: 'Bad',
          method: 'CUSTOM_RULE',
          params: { rules: [{ fromDay: 1, toDay: 5, amountMinor: '0' }] },
        },
        ctx,
      ),
    ).rejects.toThrow(/rules\[0\]\.amountMinor/i);
  });

  it('accepts contiguous tiers and creates an audited rule', async () => {
    const { createPenaltyRule } = await import('../src/services/penaltyService');
    const dto = await createPenaltyRule(
      {
        name: 'Good',
        method: 'CUSTOM_RULE',
        params: {
          rules: [
            { fromDay: 1, toDay: 5, amountMinor: '1000' },
            { fromDay: 6, toDay: null, amountMinor: '2000' },
          ],
        },
      },
      ctx,
    );
    expect(dto.id).toBeTruthy();
    expect(audits.some((a) => a.action === 'PENALTY_RULE_CREATED')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

describe('Phase 1 — penalty preview', () => {
  it('previews an inline rule for a due date', async () => {
    const { previewPenaltyRule } = await import('../src/services/penaltyService');
    const preview = await previewPenaltyRule({
      method: 'CUSTOM_RULE',
      params: {
        rules: [
          { fromDay: 1, toDay: 5, amountMinor: '1000' },
          { fromDay: 6, toDay: null, amountMinor: '2000' },
        ],
      },
      dueDate: '2026-12-01',
      today: '2026-12-06',
    });
    // 5 overdue days, no grace => days 1-5 at 1000 each
    expect(preview.planned).toHaveLength(5);
    expect(preview.totalMinor).toBe('5000');
    expect(preview.totalText).toBe('50.00');
    expect(preview.rule.source).toBe('inline');
    expect(preview.overdueDays).toBe(5);
  });

  it('does not re-charge days an occurrence was already charged', async () => {
    vi.spyOn(prisma.scheduleOccurrence, 'findUnique').mockResolvedValue({
      id: OCC_ID,
      dueDate: new Date('2026-12-01T00:00:00.000Z'),
      graceUntil: null,
      gracePausedDays: 0,
      schedule: { gracePeriodDays: 0, penaltyRuleId: null },
      penalties: [
        { penaltyDate: new Date('2026-12-01T00:00:00.000Z'), amountMinor: 1000n, waivedMinor: 0n },
        { penaltyDate: new Date('2026-12-02T00:00:00.000Z'), amountMinor: 1000n, waivedMinor: 0n },
      ],
    } as never);

    const { previewPenaltyRule } = await import('../src/services/penaltyService');
    const preview = await previewPenaltyRule({ occurrenceId: OCC_ID, today: '2026-12-06' });
    expect(preview.alreadyChargedMinor).toBe('2000');
    // days 1-2 already charged => only days 3-5 remain (3 x 1000)
    expect(preview.planned.map((p) => p.day)).toEqual([3, 4, 5]);
    expect(preview.totalMinor).toBe('3000');
  });

  it('clamps the preview at maxPenaltyMinor', async () => {
    const { previewPenaltyRule } = await import('../src/services/penaltyService');
    const preview = await previewPenaltyRule({
      method: 'FIXED_DAILY',
      params: { dailyAmountMinor: '1000' },
      maxPenaltyMinor: 2500n,
      dueDate: '2026-12-01',
      today: '2026-12-06',
    });
    expect(preview.totalMinor).toBe('2500'); // capped exactly, never exceeded
  });

  it('previews an already-saved rule by id', async () => {
    const { previewPenaltyRule } = await import('../src/services/penaltyService');
    const preview = await previewPenaltyRule({
      ruleId: RULE_UUID,
      dueDate: '2026-12-01',
      today: '2026-12-06',
    });
    expect(preview.rule.source).toBe('ruleId');
    expect(preview.rule.id).toBe(RULE_UUID);
    expect(preview.totalMinor).toBe('5000');
  });
});

// ---------------------------------------------------------------------------
// Per-schedule rule assignment
// ---------------------------------------------------------------------------

describe('Phase 1 — schedule rule assignment', () => {
  it('prefers the schedule rule over the global rule', async () => {
    const { getRuleForSchedule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findFirst').mockImplementation((async (args: { where: Record<string, unknown> }) => {
      if (args.where.id === OTHER_RULE_UUID) return baseRule({ id: OTHER_RULE_UUID, name: 'Schedule rule' }) as never;
      return baseRule() as never;
    }) as never);

    const rule = await getRuleForSchedule({ id: 'sched-1', penaltyRuleId: OTHER_RULE_UUID });
    expect(rule.id).toBe(OTHER_RULE_UUID);
    expect(rule.name).toBe('Schedule rule');
  });

  it('a disabled schedule rule means no new penalties (no silent global fallback)', async () => {
    const { getRuleForSchedule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findFirst').mockResolvedValue(
      baseRule({ id: OTHER_RULE_UUID, enabled: false }) as never,
    );

    const rule = await getRuleForSchedule({ id: 'sched-1', penaltyRuleId: OTHER_RULE_UUID });
    expect(rule.id).toBe(OTHER_RULE_UUID);
    expect(rule.enabled).toBe(false);
  });

  it('falls back to the global rule when the assignment was archived', async () => {
    const { getRuleForSchedule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findFirst').mockImplementation((async (args: { where: Record<string, unknown> }) => {
      if (args.where.id === OTHER_RULE_UUID) return null; // archived assignment
      return baseRule() as never;
    }) as never);

    const rule = await getRuleForSchedule({ id: 'sched-1', penaltyRuleId: OTHER_RULE_UUID });
    expect(rule.id).toBe(RULE_UUID);
  });

  it('uses the global rule when the schedule has no assignment', async () => {
    const { getRuleForSchedule } = await import('../src/services/penaltyService');
    const rule = await getRuleForSchedule({ id: 'sched-1', penaltyRuleId: null });
    expect(rule.id).toBe(RULE_UUID);
    // only the global lookup ran — no by-id query
    expect(prisma.penaltyRule.findFirst).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Lifecycle: activate / deactivate / delete / restore
// ---------------------------------------------------------------------------

describe('Phase 1 — rule lifecycle', () => {
  it('deactivates and reactivates a rule with audit entries', async () => {
    const { setPenaltyRuleEnabled } = await import('../src/services/penaltyService');
    let row: Record<string, unknown> = baseRule(); // starts enabled
    vi.spyOn(prisma.penaltyRule, 'findUnique').mockImplementation((async () => row) as never);
    vi.spyOn(prisma.penaltyRule, 'update').mockImplementation((async (args: { data: Record<string, unknown> }) => {
      row = { ...row, ...args.data };
      return row;
    }) as never);

    await setPenaltyRuleEnabled(RULE_UUID, false, ctx);
    expect(prisma.penaltyRule.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: RULE_UUID }, data: { enabled: false } }),
    );
    expect(audits.some((a) => a.action === 'PENALTY_RULE_DEACTIVATED')).toBe(true);

    await setPenaltyRuleEnabled(RULE_UUID, true, ctx);
    expect(audits.some((a) => a.action === 'PENALTY_RULE_ACTIVATED')).toBe(true);
  });

  it('is idempotent — toggling to the current state performs no write', async () => {
    const { setPenaltyRuleEnabled } = await import('../src/services/penaltyService');
    await setPenaltyRuleEnabled(RULE_UUID, true, ctx); // rule already enabled
    expect(prisma.penaltyRule.update).not.toHaveBeenCalled();
    expect(audits).toHaveLength(0);
  });

  it('archives (never deletes) a rule that penalties reference', async () => {
    const { deletePenaltyRule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findUnique').mockResolvedValue(
      baseRule({ usageCount: 12, penalties: [{ id: 'pen-1' }] }) as never,
    );

    const result = await deletePenaltyRule(RULE_UUID, ctx);
    expect(result.archived).toBe(true);
    expect(result.deleted).toBe(false);
    expect(prisma.penaltyRule.delete).not.toHaveBeenCalled();
    expect(prisma.penaltyRule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: RULE_UUID },
        data: expect.objectContaining({ deletedAt: expect.any(Date), enabled: false }),
      }),
    );
    // assignments are detached so no schedule points at an archived rule
    expect(prisma.paymentSchedule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { penaltyRuleId: RULE_UUID }, data: { penaltyRuleId: null } }),
    );
    expect(audits.some((a) => a.action === 'PENALTY_RULE_ARCHIVED')).toBe(true);
  });

  it('hard-deletes a rule that was never used', async () => {
    const { deletePenaltyRule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findUnique').mockResolvedValue(
      baseRule({ penalties: [], usageCount: 0 }) as never,
    );

    const result = await deletePenaltyRule(RULE_UUID, ctx);
    expect(result.deleted).toBe(true);
    expect(result.archived).toBe(false);
    expect(prisma.penaltyRule.delete).toHaveBeenCalledWith({ where: { id: RULE_UUID } });
    expect(audits.some((a) => a.action === 'PENALTY_RULE_DELETED')).toBe(true);
  });

  it('restores an archived rule disabled, until explicitly activated', async () => {
    const { restorePenaltyRule } = await import('../src/services/penaltyService');
    let row: Record<string, unknown> = baseRule({
      deletedAt: new Date('2026-12-01T00:00:00.000Z'),
      enabled: false,
    });
    vi.spyOn(prisma.penaltyRule, 'findUnique').mockImplementation((async () => row) as never);
    vi.spyOn(prisma.penaltyRule, 'update').mockImplementation((async (args: { data: Record<string, unknown> }) => {
      row = { ...row, ...args.data };
      return row;
    }) as never);

    const dto = await restorePenaltyRule(RULE_UUID, ctx);
    expect(dto.deletedAt).toBeNull();
    expect(prisma.penaltyRule.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { deletedAt: null, enabled: false } }),
    );
    expect(audits.some((a) => a.action === 'PENALTY_RULE_RESTORED')).toBe(true);
  });

  it('refuses to edit an archived rule', async () => {
    const { updatePenaltyRule } = await import('../src/services/penaltyService');
    vi.spyOn(prisma.penaltyRule, 'findUnique').mockResolvedValue(
      baseRule({ deletedAt: new Date('2026-12-01T00:00:00.000Z') }) as never,
    );
    await expect(updatePenaltyRule(RULE_UUID, { name: 'New name' }, ctx)).rejects.toThrow(/archived/i);
  });
});
