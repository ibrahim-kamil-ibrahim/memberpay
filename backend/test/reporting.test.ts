import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as smsMod from '../src/services/smsService';
import * as reportMod from '../src/services/reportService';

/**
 * Phase 7 — reporting accuracy.
 *
 * Rules under test:
 *  - daily/weekly/monthly/yearly/custom ranges resolve correctly
 *  - collected cash EXCLUDES reversed payments and legacy CREDIT_APPLIED rows
 *  - refunds are counted by reversal date, separately from collections
 *  - credit ledger breakdown: received / allocated / refunded / unallocated
 *  - outstanding = principal + penalties - credit (exact bigint math)
 *  - payment-type breakdown comes from real rows
 *  - PDF and Excel statement exports produce real files
 *
 * Everything runs against an in-memory Prisma double (no real DB writes).
 */

const prisma = prismaMod.prisma;

let capturedWhere: Record<string, unknown>[];
let capturedSql: string[];

beforeEach(() => {
  capturedWhere = [];
  capturedSql = [];

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z')); // Wednesday, Addis => 2026-12-09

  vi.spyOn(prisma.payment, 'findMany').mockResolvedValue([
    {
      id: 'pay-1',
      amountMinor: 10000n,
      paymentDate: new Date('2026-12-01T00:00:00.000Z'),
      member: { id: 'm-1', memberNumber: 'MBR-0001', fullName: 'Member One' },
    },
    {
      id: 'pay-2',
      amountMinor: 5000n,
      paymentDate: new Date('2026-12-02T00:00:00.000Z'),
      member: { id: 'm-2', memberNumber: 'MBR-0002', fullName: 'Member Two' },
    },
  ] as never);

  vi.spyOn(prisma.payment, 'aggregate').mockImplementation((async (args: { where: Record<string, unknown> }) => {
    capturedWhere.push(args.where);
    if (args.where.reversedAt !== undefined && args.where.reversedAt !== null) {
      // refunds query (reversedAt range)
      return { _sum: { amountMinor: 3000n }, _count: 1 } as never;
    }
    // cash collected query
    return { _sum: { amountMinor: 15000n }, _count: 2 } as never;
  }) as never);

  vi.spyOn(prisma.payment, 'groupBy').mockImplementation((async (args: { by: string[] }) => {
    capturedWhere.push({ groupBy: args.by[0] });
    if (args.by[0] === 'method') {
      return [
        { method: 'CASH', _count: 2, _sum: { amountMinor: 15000n } },
        { method: 'OTHER', _count: 1, _sum: { amountMinor: 2000n } },
      ] as never;
    }
    return [
      { type: 'FULL', _count: 1, _sum: { amountMinor: 10000n } },
      { type: 'PARTIAL', _count: 1, _sum: { amountMinor: 5000n } },
      { type: 'OVERPAYMENT', _count: 1, _sum: { amountMinor: 2000n } },
      { type: null, _count: 1, _sum: { amountMinor: 700n } }, // legacy row
    ] as never;
  }) as never);

  vi.spyOn(prisma.payment, 'count').mockResolvedValue(3 as never);

  vi.spyOn(prisma.creditLedger, 'groupBy').mockResolvedValue([
    { type: 'RECEIVED', _count: 2, _sum: { amountMinor: 8000n } },
    { type: 'ALLOCATED', _count: 1, _sum: { amountMinor: 5000n } },
    { type: 'REFUNDED', _count: 1, _sum: { amountMinor: 1000n } },
  ] as never);

  vi.spyOn(prisma.penalty, 'findMany').mockResolvedValue([
    {
      id: 'pen-1',
      penaltyDate: new Date('2026-12-03T00:00:00.000Z'),
      amountMinor: 2000n,
      waivedMinor: 500n,
      status: 'PARTIALLY_WAIVED',
      method: 'FIXED_DAILY',
      member: { memberNumber: 'MBR-0001', fullName: 'Member One' },
    },
  ] as never);
  vi.spyOn(prisma.penalty, 'aggregate').mockResolvedValue({ _sum: { waivedMinor: 500n }, _count: 1 } as never);

  vi.spyOn(prisma, '$queryRaw').mockImplementation(((strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?');
    capturedSql.push(sql);
    if (sql.includes('GROUP BY payment_date')) {
      return Promise.resolve([{ day: new Date('2026-12-01T00:00:00.000Z'), total: 10000n, count: 1n }]);
    }
    // outstanding snapshot (this query has no interpolations)
    return Promise.resolve([{ principal: 50000n, penalty: 2000n, credit: 1000n, overdue: 3000n }]);
  }) as never);

  vi.spyOn(smsMod, 'getSmsStats').mockResolvedValue({
    total: 12,
    byStatus: { SENT: 8, DELIVERED: 3, FAILED: 1 },
    deliveredRate: 91.7,
    providerDeliversLive: false,
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Phase 7 — report ranges', () => {
  it('resolves daily to today only', () => {
    const range = reportMod.resolveRange({ period: 'daily' });
    expect(range.from).toBe('2026-12-09');
    expect(range.to).toBe('2026-12-09');
  });

  it('resolves weekly to the ISO week containing today', () => {
    const range = reportMod.resolveRange({ period: 'weekly' });
    expect(range.from <= '2026-12-09').toBe(true);
    expect(range.to >= '2026-12-09').toBe(true);
  });

  it('resolves monthly and yearly around today', () => {
    const month = reportMod.resolveRange({ period: 'monthly' });
    expect(month.from).toBe('2026-12-01');
    expect(month.to).toBe('2026-12-31');
    const year = reportMod.resolveRange({ period: 'yearly' });
    expect(year.from).toBe('2026-01-01');
    expect(year.to).toBe('2026-12-31');
  });

  it('validates custom ranges', () => {
    expect(() => reportMod.resolveRange({ period: 'custom', from: '2026-12-10', to: '2026-12-01' })).toThrow(/on or before/);
    expect(() => reportMod.resolveRange({ period: 'custom', from: '2026-12-01' })).toThrow(/both from and to/);
    const ok = reportMod.resolveRange({ period: 'custom', from: '2026-11-01', to: '2026-11-30' });
    expect(ok.period).toBe('custom');
  });
});

describe('Phase 7 — financial report accuracy', () => {
  it('counts only kept cash: reversed and CREDIT_APPLIED rows are excluded', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    // The cash aggregate must carry both guards.
    const cashWhere = capturedWhere.find((w) => w.reversedAt === null);
    expect(cashWhere).toBeDefined();
    expect(JSON.stringify(cashWhere)).toContain('CREDIT_APPLIED');
    expect(cashWhere!.OR).toBeDefined();

    // The daily SQL carries them too.
    const dailySql = capturedSql.find((s) => s.includes('GROUP BY payment_date'));
    expect(dailySql).toContain('reversed_at IS NULL');
    expect(dailySql).toContain("type <> 'CREDIT_APPLIED'");

    expect(report.totals.paymentsCollected).toBe('15000');
    expect(report.totals.paymentsCount).toBe(2);
    expect(report.totals.collectedIncome).toBe('15000');
  });

  it('reports refunds by reversal date, separately from collections', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    const refundWhere = capturedWhere.find((w) => w.reversedAt !== undefined && w.reversedAt !== null);
    expect(refundWhere).toBeDefined();
    expect(report.totals.refundsTotal).toBe('3000');
    expect(report.totals.refundsCount).toBe(1);
    // refunds never leak into collected cash
    expect(report.totals.paymentsCollected).not.toBe('18000');
  });

  it('breaks the credit ledger down into received / allocated / refunded / unallocated', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    expect(report.totals.creditReceived).toBe('8000');
    expect(report.totals.creditAllocated).toBe('5000');
    expect(report.totals.creditRefunded).toBe('1000');
    expect(report.totals.unallocatedCredit).toBe('3000'); // 8000 - 5000
  });

  it('computes outstanding as principal + penalties - credit', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    expect(report.totals.outstandingBalance).toBe('51000'); // 50000 + 2000 - 1000
    expect(report.totals.overdueBalance).toBe('3000');
    expect(report.totals.creditBalance).toBe('1000');
    expect(report.totals.penaltyOutstanding).toBe('2000');
  });

  it('exposes a payment-type breakdown including legacy rows', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    const types = Object.fromEntries(report.byType.map((t) => [t.type, t]));
    expect(types.FULL).toMatchObject({ totalMinor: '10000', count: 1 });
    expect(types.OVERPAYMENT).toMatchObject({ totalMinor: '2000', count: 1 });
    expect(types.LEGACY).toMatchObject({ totalMinor: '700', count: 1 }); // type NULL bucket
  });

  it('summarises penalties and SMS in the same report', async () => {
    const { buildReport } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });

    expect(report.totals.penaltiesApplied).toBe('2000');
    expect(report.totals.penaltiesWaived).toBe('500');
    expect(report.sms.total).toBe(12);
    expect(report.sms.deliveredRate).toBe(91.7);
    expect(report.byMethod.find((m) => m.method === 'CASH')).toMatchObject({ totalMinor: '15000', count: 2 });
  });
});

describe('Phase 7 — exports', () => {
  const statement = {
    member: { id: 'm-1', memberNumber: 'MBR-0001', fullName: 'Member One', phoneNumber: '0911223344' },
    from: '2026-11-01' as const,
    to: '2026-12-31' as const,
    entries: [
      {
        date: '2026-12-01',
        type: 'CHARGE' as const,
        description: 'Installment due',
        amountMinor: '10000',
        deltaMinor: '10000',
        balanceAfterMinor: '10000',
        referenceType: 'occurrence' as const,
        referenceId: 'occ-1',
        receiptNumber: null,
        note: null,
      },
      {
        date: '2026-12-02',
        type: 'PAYMENT' as const,
        description: 'Payment received',
        amountMinor: '6000',
        deltaMinor: '-6000',
        balanceAfterMinor: '4000',
        referenceType: 'payment' as const,
        referenceId: 'pay-1',
        receiptNumber: 'RCP-0001',
        note: null,
      },
    ],
    summary: {
      chargesMinor: '10000',
      penaltiesMinor: '0',
      waivedMinor: '0',
      paymentsMinor: '6000',
      reversedMinor: '0',
      creditReceivedMinor: '0',
      creditAllocatedMinor: '0',
      creditRefundedMinor: '0',
      creditAppliedMinor: '0',
      openingBalanceMinor: '0',
      closingBalanceMinor: '4000',
    },
  };

  it('renders a real PDF for the financial report', async () => {
    const { buildReport, reportToPdf } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });
    const buffer = await reportToPdf(report);
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(500);
    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('renders a real Excel workbook for the financial report', async () => {
    const { buildReport, reportToExcel } = await import('../src/services/reportService');
    const report = await buildReport({ period: 'monthly' });
    const buffer = await reportToExcel(report);
    expect(buffer.length).toBeGreaterThan(500);
    // XLSX is a zip container: "PK" magic
    expect(buffer.subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('renders a member statement PDF and Excel', async () => {
    const { statementToPdf, statementToExcel } = await import('../src/services/reportService');
    const pdf = await statementToPdf(statement as never);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const xlsx = await statementToExcel(statement as never);
    expect(xlsx.subarray(0, 2).toString('ascii')).toBe('PK');
  });

  it('getMemberStatementExport proxies to the statement service', async () => {
    const stmtSpy = vi.spyOn(await import('../src/services/memberStatementService'), 'getMemberStatement');
    stmtSpy.mockResolvedValue(statement as never);
    const { getMemberStatementExport } = await import('../src/services/reportService');
    const result = await getMemberStatementExport('m-1', { from: '2026-11-01', to: '2026-12-31' });
    expect(stmtSpy).toHaveBeenCalledWith('m-1', { from: '2026-11-01', to: '2026-12-31' });
    expect(result.member.memberNumber).toBe('MBR-0001');
    stmtSpy.mockRestore();
  });
});
