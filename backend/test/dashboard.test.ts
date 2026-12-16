import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as smsMod from '../src/services/smsService';
import * as paymentMod from '../src/services/paymentService';
import * as scheduleMod from '../src/services/scheduleService';

/**
 * Phase 8 — dashboard financial accuracy.
 *
 * Rules under test:
 *  - received / today / month payment totals exclude reversed payments and
 *    legacy CREDIT_APPLIED rows (only kept cash is income)
 *  - credit balance is exposed as a LIABILITY, never as collected income
 *  - due-today and month-refund totals exist and are reported
 *  - the 30-day / 12-month / method chart series carry the same cash guards
 *  - recent payments on the dashboard only show kept cash
 *
 * Everything runs against an in-memory Prisma double (no real DB writes).
 */

const prisma = prismaMod.prisma;

let capturedSql: string[];
let recentPaymentsWhere: Record<string, unknown> | null;

beforeEach(() => {
  capturedSql = [];
  recentPaymentsWhere = null;

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));

  vi.spyOn(prisma.member, 'groupBy').mockResolvedValue([
    { status: 'ACTIVE', _count: 4 },
    { status: 'ARCHIVED', _count: 1 },
  ] as never);
  vi.spyOn(prisma.scheduleOccurrence, 'findMany').mockResolvedValue([] as never);
  vi.spyOn(prisma.smsLog, 'findMany').mockResolvedValue([] as never);
  vi.spyOn(prisma.penalty, 'aggregate').mockResolvedValue({
    _sum: { amountMinor: 3000n, waivedMinor: 500n },
    _count: 7,
  } as never);

  vi.spyOn(prisma.payment, 'findMany').mockImplementation((async (args: { where?: Record<string, unknown> }) => {
    recentPaymentsWhere = args.where ?? null;
    return [
      {
        id: 'pay-1',
        memberId: 'm-1',
        scheduleId: null,
        occurrenceId: null,
        amountMinor: 4000n,
        paymentDate: new Date('2026-12-09T00:00:00.000Z'),
        method: 'CASH',
        methodCustom: null,
        transactionReference: null,
        type: 'FULL',
        receiptNumber: 'RCP-0001',
        notes: null,
        recordedById: 'admin-1',
        reversedAt: null,
        reversalReason: null,
        reversedById: null,
        idempotencyKey: null,
        createdAt: new Date('2026-12-09T09:00:00.000Z'),
        updatedAt: new Date('2026-12-09T09:00:00.000Z'),
        member: { fullName: 'Member One', memberNumber: 'MBR-0001' },
      },
    ];
  }) as never);

  vi.spyOn(prisma, '$queryRaw').mockImplementation(((strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    capturedSql.push(sql);
    if (sql.includes('due_today_payments')) {
      // getFinancialTotals snapshot
      return Promise.resolve([
        {
          expected_payments: 100000n,
          received_payments: 40000n,
          outstanding_payments: 60000n,
          overdue_payments: 20000n,
          due_today_payments: 5000n,
          total_penalties: 3000n,
          penalties_waived: 500n,
          penalty_outstanding: 2500n,
          today_payments: 4000n,
          month_payments: 30000n,
          month_refunds: 2000n,
          credit_balance: 7000n,
        },
      ]);
    }
    if (sql.includes('to_char')) {
      return Promise.resolve([{ month: '2026-12', total: 9000n, count: 2n }]);
    }
    if (sql.includes('GROUP BY method')) {
      return Promise.resolve([{ method: 'CASH', total: 12000n, count: 3n }]);
    }
    // daily collection series
    return Promise.resolve([{ day: new Date('2026-12-01T00:00:00.000Z'), total: 8000n }]);
  }) as never);

  vi.spyOn(smsMod, 'getSmsStats').mockResolvedValue({
    total: 5,
    byStatus: { SENT: 5 },
    deliveredRate: 100,
    providerDeliversLive: false,
  } as never);
  // Dashboard list rendering is out of scope here — return rows untouched.
  vi.spyOn(paymentMod, 'toPaymentDto').mockImplementation((p: never) => p);
  vi.spyOn(scheduleMod, 'occurrenceToDto').mockImplementation((o: never) => o);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Phase 8 — getFinancialTotals SQL guards', () => {
  it('only counts kept cash for received / today / month totals', async () => {
    const { getFinancialTotals } = await import('../src/services/balanceService');
    const totals = await getFinancialTotals();

    const sql = capturedSql.find((s) => s.includes('due_today_payments'));
    expect(sql).toBeDefined();
    // received, today and month each carry both guards
    const keptCashGuards = (sql!.match(/reversed_at IS NULL/g) ?? []).length;
    expect(keptCashGuards).toBe(3);
    const creditAppliedGuards = (sql!.match(/type <> 'CREDIT_APPLIED'/g) ?? []).length;
    expect(creditAppliedGuards).toBe(3);

    expect(totals.receivedPayments).toBe(40000n);
    expect(totals.todayPayments).toBe(4000n);
    expect(totals.monthPayments).toBe(30000n);
  });

  it('reports due-today, refunds and credit liability', async () => {
    const { getFinancialTotals } = await import('../src/services/balanceService');
    const totals = await getFinancialTotals();

    const sql = capturedSql.find((s) => s.includes('due_today_payments'))!;
    expect(sql).toContain('due_date = (now() AT TIME ZONE \'Africa/Addis_Ababa\')::date');
    expect(sql).toContain('month_refunds');
    expect(sql).toContain('reversed_at >= date_trunc');

    expect(totals.dueTodayPayments).toBe(5000n);
    expect(totals.monthRefunds).toBe(2000n);
    expect(totals.creditBalance).toBe(7000n);
    expect(totals.overduePayments).toBe(20000n);
  });
});

describe('Phase 8 — dashboard payload', () => {
  it('exposes cash-only finances with credit as a liability', async () => {
    const { getDashboard } = await import('../src/services/dashboardService');
    const dash = await getDashboard();

    const finances = dash.finances as Record<string, string>;
    expect(finances.receivedPayments).toBe('40000');
    expect(finances.collectedIncome).toBe('40000');
    expect(finances.creditLiability).toBe('7000');
    expect(finances.creditBalance).toBe('7000');
    expect(finances.dueTodayPayments).toBe('5000');
    expect(finances.monthRefunds).toBe('2000');
    expect(finances.overduePayments).toBe('20000');
  });

  it('queries recent payments with both cash guards', async () => {
    const { getDashboard } = await import('../src/services/dashboardService');
    const dash = await getDashboard();

    expect(recentPaymentsWhere).not.toBeNull();
    expect(recentPaymentsWhere!.reversedAt).toBeNull();
    expect(JSON.stringify(recentPaymentsWhere)).toContain('CREDIT_APPLIED');
    expect((dash.recentPayments as unknown[]).length).toBe(1);
  });

  it('guards every chart series with the same cash rules', async () => {
    const { getDashboard } = await import('../src/services/dashboardService');
    const dash = await getDashboard();

    // 3 series queries (daily, monthly, methods) each carry both guards
    const seriesSql = capturedSql.filter((s) => s.includes('FROM payments') && !s.includes('due_today_payments'));
    expect(seriesSql.length).toBe(3);
    for (const sql of seriesSql) {
      expect(sql).toContain('reversed_at IS NULL');
      expect(sql).toContain("type <> 'CREDIT_APPLIED'");
    }

    const charts = dash.charts as Record<string, unknown>;
    expect(Array.isArray(charts.collection)).toBe(true);
    expect(Array.isArray(charts.monthly)).toBe(true);
    expect(charts.methods).toEqual([{ method: 'CASH', totalMinor: '12000', count: 3 }]);
    // 30 daily buckets, zero-filled
    expect((charts.collection as unknown[]).length).toBe(30);
    expect((charts.monthly as unknown[]).length).toBe(12);
  });
});
