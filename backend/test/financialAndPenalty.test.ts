import { describe, expect, it } from 'vitest';
import { toMinor, formatMinor } from '../src/lib/money';
import { normalisePhone } from '../src/lib/phone';
import { addDays, diffDays, isCalendarDate } from '../src/lib/dates';
import { penaltyAmountForDay, planPenalties } from '../src/services/penaltyService';
import { renderTemplate, detectEncoding, countParts } from '../src/services/smsService';
import { ConsoleSmsAdapter } from '../src/sms/consoleAdapter';

describe('Money & Phone & Date utilities', () => {
  it('converts major units to integer minor units without floating point drift', () => {
    expect(toMinor('125.50')).toBe(12550n);
    expect(toMinor('0.01')).toBe(1n);
    expect(toMinor(100)).toBe(10000n);
    expect(formatMinor(12550n)).toBe('125.50');
  });

  it('normalizes Ethiopian phone numbers to E.164 and gateway format', () => {
    const r1 = normalisePhone('0911223344');
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.e164).toBe('251911223344');
      expect(r1.gateway).toBe('+251911223344');
    }
    const r2 = normalisePhone('+251911223344');
    expect(r2.ok).toBe(true);
    const r3 = normalisePhone('251711223344');
    expect(r3.ok).toBe(true);
    const bad = normalisePhone('12345');
    expect(bad.ok).toBe(false);
  });

  it('performs calendar date arithmetic accurately', () => {
    expect(isCalendarDate('2026-11-28')).toBe(true);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(addDays('2026-11-28', 3)).toBe('2026-12-01');
    expect(diffDays('2026-11-28', '2026-12-01')).toBe(3);
  });
});

describe('Penalty calculation engine', () => {
  const baseRule = {
    id: 'rule-1',
    name: 'Test rule',
    enabled: true,
    isDefault: true,
    gracePeriodDays: 1,
    maxPenaltyMinor: null as bigint | null,
    penaltyStartDate: null as Date | null,
    frequency: 'DAILY' as const,
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    version: 1,
  };

  it('calculates FIXED_DAILY penalty respecting grace period', () => {
    const rule = { ...baseRule, method: 'FIXED_DAILY' as const, params: { dailyAmountMinor: '1000' } };
    const planned = planPenalties({
      rule,
      dueDate: '2026-11-01',
      today: '2026-11-04', // 3 days overdue, minus 1 grace day = 2 chargeable days
      scheduleGraceDays: 1,
      existingDays: new Set(),
      alreadyCharged: 0n,
    });
    expect(planned).toHaveLength(2);
    expect(planned[0].amountMinor).toBe(1000n);
    expect(planned[1].amountMinor).toBe(1000n);
  });

  it('calculates PROGRESSIVE_DAILY penalty', () => {
    const rule = {
      ...baseRule,
      method: 'PROGRESSIVE_DAILY' as const,
      gracePeriodDays: 0,
      params: { stepAmountMinor: '1000' },
    };
    expect(penaltyAmountForDay(rule, 1)).toBe(1000n);
    expect(penaltyAmountForDay(rule, 2)).toBe(2000n);
    expect(penaltyAmountForDay(rule, 3)).toBe(3000n);
  });

  it('calculates CUSTOM_RULE tiers and FIXED_ONE_TIME', () => {
    const customRule = {
      ...baseRule,
      method: 'CUSTOM_RULE' as const,
      gracePeriodDays: 0,
      params: {
        rules: [
          { fromDay: 1, toDay: 3, amountMinor: '500' },
          { fromDay: 4, toDay: 10, amountMinor: '1500' },
        ],
      },
    };
    expect(penaltyAmountForDay(customRule, 2)).toBe(500n);
    expect(penaltyAmountForDay(customRule, 5)).toBe(1500n);

    const oneTime = {
      ...baseRule,
      method: 'FIXED_ONE_TIME' as const,
      gracePeriodDays: 0,
      frequency: 'ONCE' as const,
      params: { oneTimeAmountMinor: '2500' },
    };
    const planned = planPenalties({
      rule: oneTime,
      dueDate: '2026-11-01',
      today: '2026-11-05',
      scheduleGraceDays: 0,
      existingDays: new Set(),
      alreadyCharged: 0n,
    });
    expect(planned).toHaveLength(1);
    expect(planned[0].amountMinor).toBe(2500n);
  });

  it('respects maxPenaltyMinor cap and prevents duplicate days', () => {
    const rule = {
      ...baseRule,
      method: 'FIXED_DAILY' as const,
      gracePeriodDays: 0,
      maxPenaltyMinor: 1500n,
      params: { dailyAmountMinor: '1000' },
    };
    const capped = planPenalties({
      rule,
      dueDate: '2026-11-01',
      today: '2026-11-05',
      scheduleGraceDays: 0,
      existingDays: new Set(),
      alreadyCharged: 0n,
    });
    const total = capped.reduce((s, p) => s + p.amountMinor, 0n);
    expect(total).toBe(1500n);

    const deduped = planPenalties({
      rule,
      dueDate: '2026-11-01',
      today: '2026-11-03',
      scheduleGraceDays: 0,
      existingDays: new Set(['2026-11-01']),
      alreadyCharged: 1000n,
    });
    expect(deduped).toHaveLength(1);
    expect(deduped[0].amountMinor).toBe(500n);
  });
});

describe('SMS rendering & console adapter', () => {
  it('renders Afaan Oromoo templates and detects GSM7 vs UCS2 encoding', () => {
    const body = 'Akkam jirtu {member_name}? Kaffaltiin keessan {amount} guyyaa {due_date} irratti kaffalamuu qaba.';
    const rendered = renderTemplate(body, {
      member_name: 'Chaltu',
      amount: '500.00 Birr',
      due_date: '2026-12-01',
    });
    expect(rendered).toContain('Chaltu');
    expect(rendered).toContain('500.00 Birr');
    expect(detectEncoding(rendered)).toBe('GSM7');
    expect(countParts(rendered)).toBe(1);
    expect(detectEncoding('Selam 👋')).toBe('UCS2');
  });

  it('records console SMS adapter output cleanly', async () => {
    const adapter = new ConsoleSmsAdapter();
    const res = await adapter.send({ to: '251911223344', message: 'Test SMS', reference: 'ref-1' });
    expect(adapter.name).toBe('console');
    expect(adapter.delivers).toBe(false);
    expect(res.success).toBe(true);
    // No provider reference exists for a local recording, and a fabricated
    // console-<timestamp> id would be mistaken for a real one.
    expect(res.providerMessageId).toBeUndefined();
  });
});
