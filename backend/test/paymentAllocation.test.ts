import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as prismaMod from '../src/db/prisma';
import * as settingsMod from '../src/services/settingsService';
import * as balanceMod from '../src/services/balanceService';
import * as scheduleMod from '../src/services/scheduleService';
import * as auditMod from '../src/services/auditService';
import * as idsMod from '../src/lib/ids';

/**
 * Phases 2+3 — payment allocation, member credit ledger and payment reversal.
 *
 * Financial accuracy rules under test:
 *  - FULL / PARTIAL / OVERPAYMENT / ADVANCE are computed server-side
 *  - money is allocated principal-first, oldest installment first
 *  - overpayment becomes member credit with an append-only ledger row
 *  - apply-credit allocates directly (no fake Payment row) and only the
 *    applied portion leaves the credit balance
 *  - reversal undoes the exact principal/penalty split, refunds credit only
 *    up to what is still available (clamp at zero) and is idempotent
 *  - legacy payments without allocation records are refused, never guessed
 *
 * Everything runs against an in-memory Prisma double (no real DB writes).
 */

const prisma = prismaMod.prisma;

const MEMBER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SCHED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OCC1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
const OCC2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
const OCC_OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddd03';
const ADMIN = 'admin-1';

const ctx = { adminId: ADMIN, ip: '127.0.0.1', userAgent: 'test' };

interface OccRow {
  id: string;
  scheduleId: string;
  memberId: string;
  amountMinor: bigint;
  paidMinor: bigint;
  penaltyMinor: bigint;
  waivedMinor: bigint;
  penaltyPaidMinor: bigint;
  status: string;
  dueDate: Date;
  closedAt: Date | null;
}

interface PaymentRow {
  id: string;
  memberId: string;
  scheduleId: string | null;
  occurrenceId: string | null;
  amountMinor: bigint;
  paymentDate: Date;
  method: string;
  methodCustom: string | null;
  transactionReference: string | null;
  type: string | null;
  receiptNumber: string | null;
  notes: string | null;
  recordedById: string | null;
  reversedAt: Date | null;
  reversalReason: string | null;
  reversedById: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  member: { fullName: string; memberNumber: string };
}

let occRows: Map<string, OccRow>;
let payments: PaymentRow[];
let allocs: Array<Record<string, unknown>>;
let ledger: Array<Record<string, unknown>>;
let audits: Array<Record<string, unknown>>;
let credit: bigint;
let receiptSeq: number;
let overpaymentPolicy: 'credit' | 'reject';

function makeOcc(id: string, overrides: Partial<OccRow> = {}): OccRow {
  return {
    id,
    scheduleId: SCHED_ID,
    memberId: MEMBER_ID,
    amountMinor: 10000n,
    paidMinor: 0n,
    penaltyMinor: 0n,
    waivedMinor: 0n,
    penaltyPaidMinor: 0n,
    status: 'OPEN',
    dueDate: new Date('2026-12-01T00:00:00.000Z'),
    closedAt: null,
    ...overrides,
  };
}

function computeBalance() {
  let principalOutstanding = 0n;
  let penaltyOutstanding = 0n;
  let penaltyApplied = 0n;
  let penaltyWaived = 0n;
  for (const o of occRows.values()) {
    if (o.status === 'CANCELLED' || o.status === 'WRITTEN_OFF') continue;
    const p = o.amountMinor - (o.paidMinor - o.penaltyPaidMinor);
    if (p > 0n) principalOutstanding += p;
    const pn = o.penaltyMinor - o.waivedMinor - o.penaltyPaidMinor;
    if (pn > 0n) penaltyOutstanding += pn;
    penaltyApplied += o.penaltyMinor;
    penaltyWaived += o.waivedMinor;
  }
  const raw = principalOutstanding + penaltyOutstanding - credit;
  return {
    principalOutstanding,
    penaltyOutstanding,
    penaltyApplied,
    penaltyWaived,
    creditMinor: credit,
    principalPaid: 0n,
    expectedTotal: 0n,
    overduePrincipal: 0n,
    overdueCount: 0n,
    totalOutstanding: raw > 0n ? raw : 0n,
    rawBalance: raw,
    nextDueDate: null,
  };
}

beforeEach(() => {
  occRows = new Map();
  payments = [];
  allocs = [];
  ledger = [];
  audits = [];
  credit = 0n;
  receiptSeq = 0;
  overpaymentPolicy = 'credit';

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T10:00:00.000Z')); // Addis => 2026-12-06

  vi.spyOn(prisma, '$transaction').mockImplementation(
    (async (fn: (c: typeof prisma) => Promise<unknown>) => fn(prisma)) as never,
  );
  // Tagged-template row lock: always yields the member's current credit.
  vi.spyOn(prisma, '$queryRaw').mockImplementation((async () => [{ id: MEMBER_ID, credit_minor: credit }]) as never);

  vi.spyOn(prisma.member, 'findUniqueOrThrow').mockImplementation(
    (async () => ({
      id: MEMBER_ID,
      fullName: 'Test Member',
      memberNumber: 'MBR-0001',
      status: 'ACTIVE',
      creditMinor: credit,
    })) as never,
  );
  vi.spyOn(prisma.member, 'update').mockImplementation((async (args: { where: { id: string }; data: Record<string, any> }) => {
    const d = args.data.creditMinor;
    if (d?.increment) credit += d.increment;
    if (d?.decrement) credit -= d.decrement;
    return { id: args.where.id, creditMinor: credit };
  }) as never);

  vi.spyOn(prisma.scheduleOccurrence, 'findMany').mockImplementation(
    (async (args: { where: Record<string, any> }) => {
      let rows = [...occRows.values()];
      const w = args.where ?? {};
      if (w.id?.in) rows = rows.filter((r) => w.id.in.includes(r.id));
      if (w.memberId) rows = rows.filter((r) => r.memberId === w.memberId);
      if (w.scheduleId) rows = rows.filter((r) => r.scheduleId === w.scheduleId);
      if (w.status?.not) rows = rows.filter((r) => r.status !== w.status.not);
      rows.sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
      return rows;
    }) as never,
  );
  vi.spyOn(prisma.scheduleOccurrence, 'findUnique').mockImplementation(
    (async (args: { where: { id: string } }) => occRows.get(args.where.id) ?? null) as never,
  );
  vi.spyOn(prisma.scheduleOccurrence, 'findUniqueOrThrow').mockImplementation(
    (async (args: { where: { id: string } }) => {
      const row = occRows.get(args.where.id);
      if (!row) throw new Error('not found');
      return row;
    }) as never,
  );
  vi.spyOn(prisma.scheduleOccurrence, 'update').mockImplementation(
    (async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = occRows.get(args.where.id)!;
      Object.assign(row, args.data);
      return row;
    }) as never,
  );

  vi.spyOn(prisma.payment, 'findUnique').mockImplementation(
    (async (args: { where: Record<string, string> }) => {
      const w = args.where;
      if (w.idempotencyKey) return payments.find((p) => p.idempotencyKey === w.idempotencyKey) ?? null;
      if (w.receiptNumber) return payments.find((p) => p.receiptNumber === w.receiptNumber) ?? null;
      if (w.id) return payments.find((p) => p.id === w.id) ?? null;
      return null;
    }) as never,
  );
  vi.spyOn(prisma.payment, 'create').mockImplementation((async (args: { data: Record<string, any> }) => {
    const d = args.data;
    const row: PaymentRow = {
      id: `pay-${payments.length + 1}`,
      memberId: d.memberId,
      scheduleId: d.scheduleId ?? null,
      occurrenceId: d.occurrenceId ?? null,
      amountMinor: d.amountMinor,
      paymentDate: d.paymentDate,
      method: d.method,
      methodCustom: d.methodCustom ?? null,
      transactionReference: d.transactionReference ?? null,
      type: d.type ?? null,
      receiptNumber: d.receiptNumber ?? null,
      notes: d.notes ?? null,
      recordedById: d.recordedById ?? null,
      reversedAt: null,
      reversalReason: null,
      reversedById: null,
      idempotencyKey: d.idempotencyKey ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
      member: { fullName: 'Test Member', memberNumber: 'MBR-0001' },
    };
    payments.push(row);
    return row;
  }) as never);
  vi.spyOn(prisma.payment, 'update').mockImplementation(
    (async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const p = payments.find((x) => x.id === args.where.id)!;
      Object.assign(p, args.data);
      return p;
    }) as never,
  );

  vi.spyOn(prisma.paymentAllocation, 'create').mockImplementation(
    (async (args: { data: Record<string, unknown> }) => {
      const row = { id: `alloc-${allocs.length + 1}`, reversedAt: null, createdAt: new Date(), ...args.data };
      allocs.push(row);
      return row;
    }) as never,
  );
  vi.spyOn(prisma.paymentAllocation, 'findMany').mockImplementation(
    (async (args: { where: Record<string, any> }) => {
      const w = args.where ?? {};
      return allocs
        .filter((a) => (w.paymentId ? a.paymentId === w.paymentId : true))
        .filter((a) => (w.reversedAt === null ? a.reversedAt === null : true))
        .map((a) => ({ ...a, occurrence: occRows.get(a.occurrenceId as string) }));
    }) as never,
  );
  vi.spyOn(prisma.paymentAllocation, 'update').mockImplementation(
    (async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const a = allocs.find((x) => x.id === args.where.id)!;
      Object.assign(a, args.data);
      return a;
    }) as never,
  );

  vi.spyOn(prisma.creditLedger, 'create').mockImplementation(
    (async (args: { data: Record<string, unknown> }) => {
      const row = { id: `ledger-${ledger.length + 1}`, createdAt: new Date(), ...args.data };
      ledger.push(row);
      return row;
    }) as never,
  );
  vi.spyOn(prisma.creditLedger, 'findFirst').mockImplementation(
    (async (args: { where: Record<string, any> }) => {
      const w = args.where ?? {};
      return (
        ledger.find(
          (l) =>
            (w.paymentId ? l.paymentId === w.paymentId : true) && (w.type ? l.type === w.type : true),
        ) ?? null
      );
    }) as never,
  );

  vi.spyOn(prisma.paymentReceipt, 'create').mockResolvedValue({ id: 'receipt-1' } as never);
  vi.spyOn(prisma.notificationJob, 'updateMany').mockResolvedValue({ count: 0 } as never);
  vi.spyOn(prisma.auditLog, 'create').mockImplementation((async (args: { data: Record<string, unknown> }) => {
    audits.push(args.data as never);
    return { id: `audit-${audits.length}` } as never;
  }) as never);

  vi.spyOn(prisma.paymentSchedule, 'findUniqueOrThrow').mockResolvedValue({
    id: SCHED_ID,
    memberId: MEMBER_ID,
    status: 'ACTIVE',
    recurrenceType: 'RECURRING',
    nextDueDate: null,
  } as never);
  vi.spyOn(prisma.paymentSchedule, 'update').mockImplementation(
    (async (args: { data: Record<string, unknown> }) => ({ id: SCHED_ID, ...args.data })) as never,
  );

  vi.spyOn(settingsMod, 'getPaymentSettings').mockImplementation(
    (async () => ({
      overpaymentPolicy,
      allowPartialPayments: true,
      receiptPrefix: 'RCP',
    })) as never,
  );
  vi.spyOn(balanceMod, 'getMemberBalance').mockImplementation((async () => computeBalance()) as never);
  vi.spyOn(balanceMod, 'getScheduleBalance').mockImplementation((async (scheduleId: string) => {
    let openCount = 0n;
    for (const o of occRows.values()) {
      if (o.scheduleId !== scheduleId) continue;
      if (o.status === 'CANCELLED' || o.status === 'WRITTEN_OFF') continue;
      const p = o.amountMinor - (o.paidMinor - o.penaltyPaidMinor);
      const pn = o.penaltyMinor - o.waivedMinor - o.penaltyPaidMinor;
      if (p > 0n || pn > 0n) openCount += 1n;
    }
    return {
      scheduleId,
      status: 'ACTIVE',
      dueDate: '2026-12-01',
      nextDueDate: null,
      openCount,
      principalOutstanding: 0n,
      paid: 0n,
      expected: 0n,
      penaltyOutstanding: 0n,
      penaltyApplied: 0n,
      penaltyWaived: 0n,
      overdueCount: 0n,
      overduePrincipal: 0n,
      totalOutstanding: 0n,
    } as never;
  }) as never);
  vi.spyOn(scheduleMod, 'ensureOccurrences').mockResolvedValue(0 as never);
  vi.spyOn(scheduleMod, 'refreshScheduleDueDates').mockResolvedValue(undefined as never);
  vi.spyOn(idsMod, 'nextReceiptNumber').mockImplementation(
    (async () => `RCP-${String(++receiptSeq).padStart(4, '0')}`) as never,
  );
  vi.spyOn(auditMod, 'recordAudit').mockImplementation((async (entry: Record<string, unknown>) => {
    audits.push(entry);
  }) as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Payment classification + allocation
// ---------------------------------------------------------------------------

describe('Phase 2 — payment classification and allocation', () => {
  it('classifies an exactly-covered payment as FULL and closes the installment', async () => {
    occRows.set(OCC1, makeOcc(OCC1));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 10000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('FULL');
    expect(payment.receiptNumber).toBe('RCP-0001');
    expect(allocs).toHaveLength(1);
    expect(allocs[0]).toMatchObject({ principalMinor: 10000n, penaltyMinor: 0n, amountMinor: 10000n });
    const occ = occRows.get(OCC1)!;
    expect(occ.status).toBe('PAID');
    expect(occ.paidMinor).toBe(10000n);
    expect(occ.closedAt).toBeInstanceOf(Date);
    expect(credit).toBe(0n);
  });

  it('classifies an underpayment as PARTIAL and never closes the installment', async () => {
    occRows.set(OCC1, makeOcc(OCC1));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 4000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('PARTIAL');
    const occ = occRows.get(OCC1)!;
    expect(occ.status).toBe('PARTIALLY_PAID');
    expect(occ.paidMinor).toBe(4000n);
    expect(occ.closedAt).toBeNull();
  });

  it('allocates principal before penalties within one installment', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 10000n, penaltyMinor: 2000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    // 12000 due (10000 principal + 2000 penalty); pay 11000
    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 11000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('PARTIAL'); // 11000 < 12000 due
    expect(allocs[0]).toMatchObject({ principalMinor: 10000n, penaltyMinor: 1000n, amountMinor: 11000n });
    const occ = occRows.get(OCC1)!;
    expect(occ.paidMinor).toBe(11000n);
    expect(occ.penaltyPaidMinor).toBe(1000n);
    // principal fully covered => installment closed even though penalty remains
    expect(occ.status).toBe('PAID');
  });

  it('spreads money oldest-installment-first across multiple installments', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 3000n, dueDate: new Date('2026-11-01T00:00:00.000Z') }));
    occRows.set(OCC2, makeOcc(OCC2, { amountMinor: 5000n, dueDate: new Date('2026-12-01T00:00:00.000Z') }));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 6000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('PARTIAL'); // 6000 < 8000 due
    expect(allocs).toHaveLength(2);
    expect(occRows.get(OCC1)!.status).toBe('PAID');
    expect(occRows.get(OCC1)!.paidMinor).toBe(3000n);
    expect(occRows.get(OCC2)!.status).toBe('PARTIALLY_PAID');
    expect(occRows.get(OCC2)!.paidMinor).toBe(3000n);
  });

  it('credits the excess of an overpayment with a RECEIVED ledger row', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 8000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('OVERPAYMENT');
    expect(credit).toBe(3000n);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      type: 'RECEIVED',
      amountMinor: 3000n,
      balanceAfterMinor: 3000n,
      paymentId: payments[0].id,
    });
    expect(occRows.get(OCC1)!.paidMinor).toBe(5000n);
  });

  it('holds a payment with nothing due as ADVANCE credit', async () => {
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 7000n, method: 'CASH' }, ctx);

    expect(payment.type).toBe('ADVANCE');
    expect(allocs).toHaveLength(0);
    expect(credit).toBe(7000n);
    expect(ledger[0]).toMatchObject({ type: 'RECEIVED', amountMinor: 7000n, balanceAfterMinor: 7000n });
    expect(String(ledger[0].note)).toMatch(/advance/i);
  });

  it('an explicit CREDIT allocation bypasses the reject policy', async () => {
    overpaymentPolicy = 'reject';
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 9000n, method: 'CASH', allocationMode: 'CREDIT' },
      ctx,
    );

    expect(payment.type).toBe('ADVANCE');
    expect(allocs).toHaveLength(0);
    expect(credit).toBe(9000n);
  });

  it('rejects an overpayment when the policy is reject', async () => {
    overpaymentPolicy = 'reject';
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    await expect(
      recordPayment({ memberId: MEMBER_ID, amountMinor: 8000n, method: 'CASH' }, ctx),
    ).rejects.toThrow(/exceeds the outstanding balance/i);
    expect(payments).toHaveLength(0);
    expect(credit).toBe(0n);
  });

  it('MANUAL allocation pays only the selected installments', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 3000n, dueDate: new Date('2026-11-01T00:00:00.000Z') }));
    occRows.set(OCC2, makeOcc(OCC2, { amountMinor: 5000n, dueDate: new Date('2026-12-01T00:00:00.000Z') }));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 5000n, method: 'CASH', allocationMode: 'MANUAL', occurrenceIds: [OCC2] },
      ctx,
    );

    expect(payment.type).toBe('FULL'); // the selected scope was fully covered
    expect(allocs).toHaveLength(1);
    expect(allocs[0].occurrenceId).toBe(OCC2);
    expect(occRows.get(OCC1)!.paidMinor).toBe(0n); // untouched
    expect(occRows.get(OCC2)!.status).toBe('PAID');
  });

  it('refuses MANUAL allocation of another member’s installment', async () => {
    occRows.set(OCC_OTHER, makeOcc(OCC_OTHER, { memberId: OTHER_MEMBER_ID }));
    const { recordPayment } = await import('../src/services/paymentService');

    await expect(
      recordPayment(
        { memberId: MEMBER_ID, amountMinor: 1000n, method: 'CASH', allocationMode: 'MANUAL', occurrenceIds: [OCC_OTHER] },
        ctx,
      ),
    ).rejects.toThrow(/another member/i);
    expect(payments).toHaveLength(0);
  });

  it('an idempotency key can never produce two payments', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 10000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    const first = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 5000n, method: 'CASH', idempotencyKey: 'key-1' },
      ctx,
    );
    const second = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 5000n, method: 'CASH', idempotencyKey: 'key-1' },
      ctx,
    );

    expect(payments).toHaveLength(1);
    expect(second.payment.duplicate).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(occRows.get(OCC1)!.paidMinor).toBe(5000n); // charged exactly once
  });

  it('stores the custom method name only for OTHER and keeps the reference', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 10000n }));
    const { recordPayment } = await import('../src/services/paymentService');

    const { payment } = await recordPayment(
      {
        memberId: MEMBER_ID,
        amountMinor: 10000n,
        method: 'OTHER',
        methodCustom: 'Telebirr',
        transactionReference: 'TXN-9988',
      },
      ctx,
    );

    expect(payment.methodCustom).toBe('Telebirr');
    expect(payment.transactionReference).toBe('TXN-9988');
    expect(payment.type).toBe('FULL');
  });
});

// ---------------------------------------------------------------------------
// Credit application
// ---------------------------------------------------------------------------

describe('Phase 3 — apply member credit directly', () => {
  it('allocates credit without creating a Payment row', async () => {
    credit = 5000n;
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 4000n }));
    const { applyMemberCredit } = await import('../src/services/paymentService');

    const result = await applyMemberCredit({ memberId: MEMBER_ID }, ctx);

    expect(result.appliedMinor).toBe('4000');
    expect(result.creditAfterMinor).toBe('1000');
    expect(result.stayedAsCreditMinor).toBe('1000'); // only the applied portion leaves
    expect(payments).toHaveLength(0); // no fake cash row
    expect(occRows.get(OCC1)!.status).toBe('PAID');
    expect(occRows.get(OCC1)!.paidMinor).toBe(4000n);
    expect(credit).toBe(1000n);
    // one ALLOCATED ledger row with the running balance
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      type: 'ALLOCATED',
      amountMinor: 4000n,
      balanceAfterMinor: 1000n,
      occurrenceId: OCC1,
    });
    expect(audits.some((a) => a.action === 'MEMBER_CREDIT_APPLIED')).toBe(true);
  });

  it('applies only what is needed and leaves the rest as credit', async () => {
    credit = 2000n;
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { applyMemberCredit } = await import('../src/services/paymentService');

    const result = await applyMemberCredit({ memberId: MEMBER_ID }, ctx);

    expect(result.appliedMinor).toBe('2000');
    expect(result.creditAfterMinor).toBe('0');
    expect(result.occurrenceCount).toBe(1);
    expect(occRows.get(OCC1)!.status).toBe('PARTIALLY_PAID');
    expect(occRows.get(OCC1)!.paidMinor).toBe(2000n);
  });

  it('throws when the member has no open charges', async () => {
    credit = 1000n;
    const { applyMemberCredit } = await import('../src/services/paymentService');
    await expect(applyMemberCredit({ memberId: MEMBER_ID }, ctx)).rejects.toThrow(/no open charges/i);
    expect(credit).toBe(1000n); // untouched
    expect(ledger).toHaveLength(0);
  });

  it('refuses to apply more credit than is available', async () => {
    credit = 1000n;
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { applyMemberCredit } = await import('../src/services/paymentService');
    await expect(applyMemberCredit({ memberId: MEMBER_ID, amountMinor: 2000n }, ctx)).rejects.toThrow(
      /exceeds the available balance/i,
    );
    expect(credit).toBe(1000n);
    expect(occRows.get(OCC1)!.paidMinor).toBe(0n);
  });

  it('refuses to apply credit for an archived member', async () => {
    credit = 1000n;
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    vi.spyOn(prisma.member, 'findUniqueOrThrow').mockResolvedValue({
      id: MEMBER_ID,
      fullName: 'Test Member',
      memberNumber: 'MBR-0001',
      status: 'ARCHIVED',
      creditMinor: credit,
    } as never);
    const { applyMemberCredit } = await import('../src/services/paymentService');
    await expect(applyMemberCredit({ memberId: MEMBER_ID }, ctx)).rejects.toThrow(/archived member/i);
  });
});

// ---------------------------------------------------------------------------
// Reversal
// ---------------------------------------------------------------------------

describe('Phase 3 — payment reversal', () => {
  it('undoes the exact allocation split and reopens the installment', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 10000n, penaltyMinor: 2000n }));
    const { recordPayment, reversePayment } = await import('../src/services/paymentService');

    const { payment: recorded } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 11000n, method: 'CASH' },
      ctx,
    );
    expect(occRows.get(OCC1)!.status).toBe('PAID');

    const result = await reversePayment(recorded.id, { reason: 'Wrong member' }, ctx);

    expect(result.reversedAllocations).toBe(1);
    expect(result.refundedMinor).toBe('0'); // no credit was created by this payment
    const occ = occRows.get(OCC1)!;
    expect(occ.paidMinor).toBe(0n);
    expect(occ.penaltyPaidMinor).toBe(0n);
    expect(occ.status).toBe('OPEN');
    expect(occ.closedAt).toBeNull();
    expect(payments[0].reversedAt).toBeInstanceOf(Date);
    expect(payments[0].reversalReason).toBe('Wrong member');
    expect(allocs[0].reversedAt).toBeInstanceOf(Date);
    expect(result.payment.reversedAt).not.toBeNull();
    expect(audits.some((a) => a.action === 'PAYMENT_REVERSED')).toBe(true);
  });

  it('refunds credit created by the payment when it is still available', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment, reversePayment } = await import('../src/services/paymentService');

    const { payment: recorded } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 8000n, method: 'CASH' },
      ctx,
    );
    expect(credit).toBe(3000n);

    const result = await reversePayment(recorded.id, { reason: 'Duplicate entry' }, ctx);

    expect(result.refundedMinor).toBe('3000');
    expect(result.notRefundedMinor).toBe('0');
    expect(credit).toBe(0n);
    expect(ledger.some((l) => l.type === 'REFUNDED' && l.amountMinor === 3000n && l.balanceAfterMinor === 0n)).toBe(
      true,
    );
    expect(occRows.get(OCC1)!.paidMinor).toBe(0n);
  });

  it('clamps the refund at zero when the credit was already spent', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment, reversePayment } = await import('../src/services/paymentService');

    const { payment: recorded } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 8000n, method: 'CASH' },
      ctx,
    );
    expect(credit).toBe(3000n);

    // The member spends 2000 of that credit on other charges in the meantime.
    credit = 1000n;

    const result = await reversePayment(recorded.id, { reason: 'Cancelled' }, ctx);

    expect(result.refundedMinor).toBe('1000'); // only what is still there
    expect(result.notRefundedMinor).toBe('2000'); // already spent — stays spent
    expect(credit).toBe(0n); // never goes below zero
    expect(ledger.filter((l) => l.type === 'REFUNDED')).toHaveLength(1);
  });

  it('refuses to reverse a legacy payment with no allocation records', async () => {
    payments.push({
      id: 'pay-legacy',
      memberId: MEMBER_ID,
      scheduleId: null,
      occurrenceId: null,
      amountMinor: 5000n,
      paymentDate: new Date('2026-01-01T00:00:00.000Z'),
      method: 'CASH',
      methodCustom: null,
      transactionReference: null,
      type: null,
      receiptNumber: 'RCP-LEGACY',
      notes: null,
      recordedById: ADMIN,
      reversedAt: null,
      reversalReason: null,
      reversedById: null,
      idempotencyKey: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      member: { fullName: 'Test Member', memberNumber: 'MBR-0001' },
    });
    const { reversePayment } = await import('../src/services/paymentService');

    await expect(reversePayment('pay-legacy', { reason: 'test' }, ctx)).rejects.toThrow(
      /predates allocation tracking/i,
    );
    expect(payments[0].reversedAt).toBeNull();
  });

  it('is idempotent — reversing twice refunds only once', async () => {
    occRows.set(OCC1, makeOcc(OCC1, { amountMinor: 5000n }));
    const { recordPayment, reversePayment } = await import('../src/services/paymentService');

    const { payment: recorded } = await recordPayment(
      { memberId: MEMBER_ID, amountMinor: 8000n, method: 'CASH' },
      ctx,
    );

    const first = await reversePayment(recorded.id, { reason: 'First' }, ctx);
    expect(first.refundedMinor).toBe('3000');

    const second = await reversePayment(recorded.id, { reason: 'Second' }, ctx);
    expect(second.refundedMinor).toBe('0');
    expect(second.reversedAllocations).toBe(0);
    expect(credit).toBe(0n);
    expect(ledger.filter((l) => l.type === 'REFUNDED')).toHaveLength(1);
    expect(audits.filter((a) => a.action === 'PAYMENT_REVERSED')).toHaveLength(1);
  });

  it('requires a reason to reverse a payment', async () => {
    occRows.set(OCC1, makeOcc(OCC1));
    const { recordPayment, reversePayment } = await import('../src/services/paymentService');
    const { payment: recorded } = await recordPayment({ memberId: MEMBER_ID, amountMinor: 1000n, method: 'CASH' }, ctx);

    await expect(reversePayment(recorded.id, { reason: '  ' }, ctx)).rejects.toThrow(/reason/i);
    expect(payments[0].reversedAt).toBeNull();
  });

  it('reports a 404 for an unknown payment', async () => {
    const { reversePayment } = await import('../src/services/paymentService');
    await expect(reversePayment('no-such-id', { reason: 'x' }, ctx)).rejects.toThrow(/not found/i);
  });
});
