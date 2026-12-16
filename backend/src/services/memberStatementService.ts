import { prisma } from '../db/prisma';
import { errors } from '../lib/errors';
import { CalendarDate, compareDates, toCalendarDate } from '../lib/dates';
import { minorToString } from '../lib/money';

/**
 * Member statement — a chronological, running-balance ledger of everything
 * that changed what the member owes (or holds as credit).
 *
 * Balance identity (verified by tests):
 *
 *   closing balance = charges + penalties - waivers - write-offs
 *                     - cash applied to charges
 *                     - credit received + credit refunded
 *                     - opening pre-ledger credit
 *
 * and equals balanceService.rawBalance (principal + penalties - credit) for
 * the same member. Every money value stays an exact bigint in minor units.
 *
 * Delta rules (why some rows are "memo" rows with delta 0):
 *  - a cash payment's credit portion is already inside the PAYMENT row's
 *    applied split, so the RECEIVED ledger row carries only the credit part;
 *  - applying credit to charges moves money between two buckets that both
 *    feed the balance (owed down, credit down) => net zero;
 *  - the same is true of legacy CREDIT_APPLIED payment rows.
 */

export type StatementEntryType =
  | 'OPENING'
  | 'CHARGE'
  | 'PENALTY'
  | 'WAIVER'
  | 'WRITE_OFF'
  | 'PAYMENT'
  | 'CREDIT_APPLIED'
  | 'CREDIT_RECEIVED'
  | 'CREDIT_ALLOCATED'
  | 'PAYMENT_REVERSED'
  | 'CREDIT_REFUNDED';

export interface StatementEntry {
  date: CalendarDate;
  type: StatementEntryType;
  description: string;
  /** Display magnitude, always >= 0 minor units. */
  amountMinor: string;
  /** Signed effect on the running balance (may be 0 for memo rows). */
  deltaMinor: string;
  balanceAfterMinor: string;
  referenceType: 'occurrence' | 'penalty' | 'payment' | 'credit' | null;
  referenceId: string | null;
  receiptNumber: string | null;
  note: string | null;
}

export interface StatementSummary {
  chargesMinor: string;
  penaltiesMinor: string;
  waivedMinor: string;
  paymentsMinor: string;
  reversedMinor: string;
  creditReceivedMinor: string;
  creditAllocatedMinor: string;
  creditRefundedMinor: string;
  creditAppliedMinor: string;
  openingBalanceMinor: string;
  closingBalanceMinor: string;
}

export interface MemberStatement {
  member: { id: string; memberNumber: string; fullName: string; phoneNumber: string };
  from: CalendarDate | null;
  to: CalendarDate | null;
  entries: StatementEntry[];
  summary: StatementSummary;
}

/** Sort order within one day: charges first, then money movements. */
const TYPE_ORDER: Record<StatementEntryType, number> = {
  OPENING: 0,
  CHARGE: 1,
  PENALTY: 2,
  WAIVER: 3,
  WRITE_OFF: 4,
  PAYMENT: 5,
  CREDIT_APPLIED: 6,
  CREDIT_RECEIVED: 7,
  CREDIT_ALLOCATED: 8,
  PAYMENT_REVERSED: 9,
  CREDIT_REFUNDED: 10,
};

interface RawEntry {
  date: CalendarDate;
  type: StatementEntryType;
  description: string;
  amount: bigint;
  delta: bigint;
  referenceType: StatementEntry['referenceType'];
  referenceId: string | null;
  receiptNumber: string | null;
  note: string | null;
}

function sum(values: bigint[]): bigint {
  return values.reduce((acc, v) => acc + v, 0n);
}

export async function getMemberStatement(
  memberId: string,
  query: { from?: CalendarDate; to?: CalendarDate } = {},
): Promise<MemberStatement> {
  if (query.from && query.to && compareDates(query.from, query.to) > 0) {
    throw errors.validation('Statement "from" date must be on or before "to" date');
  }

  const member = await prisma.member.findUnique({
    where: { id: memberId },
    select: { id: true, memberNumber: true, fullName: true, phoneNumber: true, creditMinor: true, registeredAt: true },
  });
  if (!member) throw errors.notFound('Member not found');

  const [occurrences, penalties, payments, ledgerRows] = await Promise.all([
    prisma.scheduleOccurrence.findMany({ where: { memberId }, orderBy: { dueDate: 'asc' } }),
    prisma.penalty.findMany({ where: { memberId, status: { not: 'CANCELLED' } }, orderBy: { penaltyDate: 'asc' } }),
    prisma.payment.findMany({ where: { memberId }, orderBy: { paymentDate: 'asc' } }),
    prisma.creditLedger.findMany({ where: { memberId }, orderBy: { createdAt: 'asc' } }),
  ]);

  // Credit movements grouped by source payment.
  const receivedByPayment = new Map<string, bigint>();
  const refundedByPayment = new Map<string, bigint>();
  let ledgerReceived = 0n;
  let ledgerAllocated = 0n;
  let ledgerRefunded = 0n;
  for (const row of ledgerRows) {
    if (row.type === 'RECEIVED') {
      ledgerReceived += row.amountMinor;
      if (row.paymentId) {
        receivedByPayment.set(row.paymentId, (receivedByPayment.get(row.paymentId) ?? 0n) + row.amountMinor);
      }
    } else if (row.type === 'ALLOCATED') {
      ledgerAllocated += row.amountMinor;
    } else {
      ledgerRefunded += row.amountMinor;
      if (row.paymentId) {
        refundedByPayment.set(row.paymentId, (refundedByPayment.get(row.paymentId) ?? 0n) + row.amountMinor);
      }
    }
  }

  const raw: RawEntry[] = [];

  // ---- charges ----------------------------------------------------------
  for (const occ of occurrences) {
    if (occ.status === 'CANCELLED') continue; // never became a real charge
    if (occ.amountMinor > 0n) {
      raw.push({
        date: toCalendarDate(occ.dueDate),
        type: 'CHARGE',
        description: 'Installment due',
        amount: occ.amountMinor,
        delta: occ.amountMinor,
        referenceType: 'occurrence',
        referenceId: occ.id,
        receiptNumber: null,
        note: `Sequence ${occ.sequence}`,
      });
    }
    if (occ.status === 'WRITTEN_OFF' && occ.amountMinor > 0n) {
      raw.push({
        date: toCalendarDate(occ.closedAt ?? occ.updatedAt),
        type: 'WRITE_OFF',
        description: 'Installment written off',
        amount: occ.amountMinor,
        delta: -occ.amountMinor,
        referenceType: 'occurrence',
        referenceId: occ.id,
        receiptNumber: null,
        note: null,
      });
    }
  }

  // ---- penalties + waivers ---------------------------------------------
  for (const p of penalties) {
    if (p.amountMinor > 0n) {
      raw.push({
        date: toCalendarDate(p.penaltyDate),
        type: 'PENALTY',
        description: 'Penalty charged',
        amount: p.amountMinor,
        delta: p.amountMinor,
        referenceType: 'penalty',
        referenceId: p.id,
        receiptNumber: null,
        note: p.daysOverdue > 0 ? `${p.daysOverdue} day(s) overdue` : null,
      });
    }
    if (p.waivedMinor > 0n) {
      raw.push({
        date: toCalendarDate(p.updatedAt),
        type: 'WAIVER',
        description: 'Penalty waived',
        amount: p.waivedMinor,
        delta: -p.waivedMinor,
        referenceType: 'penalty',
        referenceId: p.id,
        receiptNumber: null,
        note: p.adjustmentReason ?? null,
      });
    }
  }

  // ---- payments ---------------------------------------------------------
  for (const pay of payments) {
    const received = receivedByPayment.get(pay.id) ?? 0n;
    const refunded = refundedByPayment.get(pay.id) ?? 0n;

    if (pay.type === 'CREDIT_APPLIED') {
      // Legacy credit application (pre-ledger): it settled charges exactly
      // like a payment, so it reduces the balance by its amount. The credit
      // it consumed is accounted for by the OPENING pre-ledger credit row.
      raw.push({
        date: toCalendarDate(pay.paymentDate),
        type: 'CREDIT_APPLIED',
        description: 'Credit balance applied to charges',
        amount: pay.amountMinor,
        delta: -pay.amountMinor,
        referenceType: 'payment',
        referenceId: pay.id,
        receiptNumber: pay.receiptNumber,
        note: 'Legacy credit application recorded before ledger history existed',
      });
      continue;
    }

    const applied = pay.amountMinor - received; // part that hit charges
    raw.push({
      date: toCalendarDate(pay.paymentDate),
      type: 'PAYMENT',
      description: pay.method === 'OTHER' && pay.methodCustom ? `Payment received (${pay.methodCustom})` : 'Payment received',
      amount: pay.amountMinor,
      delta: -applied,
      referenceType: 'payment',
      referenceId: pay.id,
      receiptNumber: pay.receiptNumber,
      note: received > 0n ? `Of which ${minorToString(received)} minor units became credit` : null,
    });

    if (pay.reversedAt) {
      // Undo exactly what the payment applied; the refund row below carries
      // the credit that was actually returned (clamped at what remained).
      raw.push({
        date: toCalendarDate(pay.reversedAt),
        type: 'PAYMENT_REVERSED',
        description: 'Payment reversed',
        amount: pay.amountMinor,
        delta: applied,
        referenceType: 'payment',
        referenceId: pay.id,
        receiptNumber: pay.receiptNumber,
        note: pay.reversalReason,
      });
      if (refunded > 0n) {
        raw.push({
          date: toCalendarDate(pay.reversedAt),
          type: 'CREDIT_REFUNDED',
          description: 'Credit refunded on reversal',
          amount: refunded,
          delta: refunded,
          referenceType: 'payment',
          referenceId: pay.id,
          receiptNumber: pay.receiptNumber,
          note: null,
        });
      }
    }
  }

  // ---- credit ledger ----------------------------------------------------
  for (const row of ledgerRows) {
    if (row.type === 'RECEIVED') {
      raw.push({
        date: toCalendarDate(row.createdAt),
        type: 'CREDIT_RECEIVED',
        description: 'Credit received',
        amount: row.amountMinor,
        delta: -row.amountMinor,
        referenceType: 'credit',
        referenceId: row.id,
        receiptNumber: null,
        note: row.note,
      });
    } else if (row.type === 'ALLOCATED') {
      raw.push({
        date: toCalendarDate(row.createdAt),
        type: 'CREDIT_ALLOCATED',
        description: 'Credit applied to installment',
        amount: row.amountMinor,
        delta: 0n,
        referenceType: 'credit',
        referenceId: row.id,
        receiptNumber: null,
        note: 'Net balance unchanged — credit converted into payment',
      });
    }
    // REFUNDED rows are rendered with their payment's reversal above.
  }

  // ---- pre-ledger (legacy) credit --------------------------------------
  // Credit that existed before the ledger table was introduced: everything
  // on the member row that no ledger movement explains. Without this row the
  // statement would not reconcile with the live balance.
  const ledgerNet = ledgerReceived - ledgerAllocated - ledgerRefunded;
  const legacyCredit = member.creditMinor - ledgerNet;
  if (legacyCredit > 0n) {
    raw.push({
      date: toCalendarDate(member.registeredAt),
      type: 'OPENING',
      description: 'Opening credit balance (before ledger history)',
      amount: legacyCredit,
      delta: -legacyCredit,
      referenceType: null,
      referenceId: null,
      receiptNumber: null,
      note: 'Credit carried over from before statement history was recorded',
    });
  }

  // ---- sort + fold into a running balance ------------------------------
  raw.sort((a, b) => {
    const byDate = compareDates(a.date, b.date);
    if (byDate !== 0) return byDate;
    const byType = TYPE_ORDER[a.type] - TYPE_ORDER[b.type];
    if (byType !== 0) return byType;
    return (a.referenceId ?? '').localeCompare(b.referenceId ?? '');
  });

  let running = 0n;
  let entries: StatementEntry[] = raw.map((r) => {
    running += r.delta;
    return {
      date: r.date,
      type: r.type,
      description: r.description,
      amountMinor: minorToString(r.amount),
      deltaMinor: minorToString(r.delta),
      balanceAfterMinor: minorToString(running),
      referenceType: r.referenceType,
      referenceId: r.referenceId,
      receiptNumber: r.receiptNumber,
      note: r.note,
    };
  });

  // ---- optional window --------------------------------------------------
  let openingBalance = 0n;
  if (query.from || query.to) {
    const before = entries.filter((e) => query.from && compareDates(e.date, query.from) < 0);
    openingBalance = sum(before.map((e) => BigInt(e.deltaMinor)));
    entries = entries.filter(
      (e) =>
        (!query.from || compareDates(e.date, query.from) >= 0) &&
        (!query.to || compareDates(e.date, query.to) <= 0),
    );
    if (before.length) {
      const opening: StatementEntry = {
        date: query.from ?? toCalendarDate(member.registeredAt),
        type: 'OPENING',
        description: 'Opening balance brought forward',
        amountMinor: minorToString(openingBalance < 0n ? -openingBalance : openingBalance),
        deltaMinor: minorToString(openingBalance),
        balanceAfterMinor: minorToString(openingBalance),
        referenceType: null,
        referenceId: null,
        receiptNumber: null,
        note: `${before.length} earlier entr${before.length === 1 ? 'y' : 'ies'} folded into this row`,
      };
      entries = [opening, ...entries];
      // re-fold so every displayed balance reflects the brought-forward opening
      let bal = openingBalance;
      entries = entries.map((e, i) => {
        if (i === 0) return e;
        bal += BigInt(e.deltaMinor);
        return { ...e, balanceAfterMinor: minorToString(bal) };
      });
    }
  }

  const closing = entries.length ? BigInt(entries[entries.length - 1].balanceAfterMinor) : openingBalance;
  const pick = (...types: StatementEntryType[]): bigint =>
    sum(entries.filter((e) => types.includes(e.type)).map((e) => BigInt(e.amountMinor)));

  const summary: StatementSummary = {
    chargesMinor: minorToString(pick('CHARGE')),
    penaltiesMinor: minorToString(pick('PENALTY')),
    waivedMinor: minorToString(pick('WAIVER')),
    paymentsMinor: minorToString(pick('PAYMENT')),
    reversedMinor: minorToString(pick('PAYMENT_REVERSED')),
    creditReceivedMinor: minorToString(pick('CREDIT_RECEIVED')),
    creditAllocatedMinor: minorToString(pick('CREDIT_ALLOCATED')),
    creditRefundedMinor: minorToString(pick('CREDIT_REFUNDED')),
    creditAppliedMinor: minorToString(pick('CREDIT_APPLIED')),
    openingBalanceMinor: minorToString(openingBalance),
    closingBalanceMinor: minorToString(closing),
  };

  return {
    member: {
      id: member.id,
      memberNumber: member.memberNumber,
      fullName: member.fullName,
      phoneNumber: member.phoneNumber,
    },
    from: query.from ?? null,
    to: query.to ?? null,
    entries,
    summary,
  };
}
