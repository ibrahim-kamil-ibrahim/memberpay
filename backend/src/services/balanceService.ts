import { Prisma } from '@prisma/client';
import { prisma, Tx } from '../db/prisma';
import { CalendarDate, toCalendarDate } from '../lib/dates';
import type { MemberBalance, ScheduleBalance } from './types';

/**
 * Balance computations.
 *
 * Every figure below is computed by PostgreSQL with integer (BIGINT) columns —
 * no JavaScript arithmetic and no floating point anywhere in the money path.
 *
 * Definitions
 *  principal outstanding = amount due - (payments applied to principal)
 *  penalty outstanding   = penalties applied - waived - payments applied to penalties
 *  member balance        = principal + penalties - available credit
 */

const MEMBER_BALANCE_SQL = `
  SELECT
    m.id::text                                          AS id,
    COALESCE(p.principal_outstanding, 0)::bigint        AS principal_outstanding,
    COALESCE(pn.penalty_outstanding, 0)::bigint         AS penalty_outstanding,
    COALESCE(pn.penalty_applied, 0)::bigint             AS penalty_applied,
    COALESCE(pn.penalty_waived, 0)::bigint              AS penalty_waived,
    m.credit_minor::bigint                              AS credit_minor,
    COALESCE(p.paid, 0)::bigint                         AS principal_paid,
    COALESCE(o.due_total, 0)::bigint                    AS expected_total,
    COALESCE(od.overdue_principal, 0)::bigint           AS overdue_principal,
    COALESCE(od.overdue_count, 0)::bigint               AS overdue_count,
    COALESCE(up.next_due, NULL)                         AS next_due_date
  FROM members m
  LEFT JOIN (
    SELECT member_id,
           SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0))::bigint AS principal_outstanding,
           SUM(paid_minor - penalty_paid_minor)::bigint                              AS paid
    FROM schedule_occurrences
    WHERE status IN ('OPEN', 'PARTIALLY_PAID')
    GROUP BY member_id
  ) p ON p.member_id = m.id
  LEFT JOIN (
    SELECT member_id,
           SUM(GREATEST(penalty_minor - waived_minor - penalty_paid_minor, 0))::bigint AS penalty_outstanding,
           SUM(penalty_minor)::bigint                                                   AS penalty_applied,
           SUM(waived_minor)::bigint                                                    AS penalty_waived
    FROM schedule_occurrences
    WHERE penalty_minor > 0
    GROUP BY member_id
  ) pn ON pn.member_id = m.id
  LEFT JOIN (
    SELECT member_id, SUM(amount_minor)::bigint AS due_total
    FROM schedule_occurrences WHERE status IN ('OPEN', 'PARTIALLY_PAID') GROUP BY member_id
  ) o ON o.member_id = m.id
  LEFT JOIN (
    SELECT member_id,
           SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0))::bigint AS overdue_principal,
           COUNT(*)::bigint                                                          AS overdue_count
    FROM schedule_occurrences
    WHERE status IN ('OPEN', 'PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Africa/Addis_Ababa')::date
    GROUP BY member_id
  ) od ON od.member_id = m.id
  LEFT JOIN (
    SELECT DISTINCT ON (member_id) member_id, due_date AS next_due
    FROM schedule_occurrences
    WHERE status IN ('OPEN', 'PARTIALLY_PAID')
    ORDER BY member_id, due_date ASC
  ) up ON up.member_id = m.id
`;

interface RawMemberBalance {
  id: string;
  principal_outstanding: bigint;
  penalty_outstanding: bigint;
  penalty_applied: bigint;
  penalty_waived: bigint;
  credit_minor: bigint;
  principal_paid: bigint;
  expected_total: bigint;
  overdue_principal: bigint;
  overdue_count: bigint;
  next_due_date: Date | null;
}

function mapMemberBalance(row: RawMemberBalance): MemberBalance {
  const balance =
    row.principal_outstanding + row.penalty_outstanding - row.credit_minor;
  return {
    principalOutstanding: row.principal_outstanding,
    penaltyOutstanding: row.penalty_outstanding,
    penaltyApplied: row.penalty_applied,
    penaltyWaived: row.penalty_waived,
    creditMinor: row.credit_minor,
    principalPaid: row.principal_paid,
    expectedTotal: row.expected_total,
    overduePrincipal: row.principal_outstanding === 0n ? 0n : row.overdue_principal,
    overdueCount: row.overdue_count,
    totalOutstanding: balance > 0n ? balance : 0n,
    rawBalance: balance,
    nextDueDate: row.next_due_date ? toCalendarDate(row.next_due_date) : null,
  };
}

export async function getMemberBalance(memberId: string, tx?: Tx): Promise<MemberBalance> {
  const client = tx ?? prisma;
  const rows = await client.$queryRaw<RawMemberBalance[]>`${Prisma.raw(MEMBER_BALANCE_SQL)} WHERE m.id = ${memberId}::uuid`;
  if (!rows.length) {
    return {
      principalOutstanding: 0n,
      penaltyOutstanding: 0n,
      penaltyApplied: 0n,
      penaltyWaived: 0n,
      creditMinor: 0n,
      principalPaid: 0n,
      expectedTotal: 0n,
      overduePrincipal: 0n,
      overdueCount: 0n,
      totalOutstanding: 0n,
      rawBalance: 0n,
      nextDueDate: null,
    };
  }
  return mapMemberBalance(rows[0]);
}

export async function getMemberBalances(memberIds: string[], tx?: Tx): Promise<Map<string, MemberBalance>> {
  const map = new Map<string, MemberBalance>();
  if (!memberIds.length) return map;
  const client = tx ?? prisma;
  const rows = await client.$queryRaw<RawMemberBalance[]>`${Prisma.raw(MEMBER_BALANCE_SQL)} WHERE m.id = ANY(${memberIds}::uuid[])`;
  for (const row of rows) map.set(row.id, mapMemberBalance(row));
  return map;
}

const SCHEDULE_BALANCE_SQL = `
  SELECT
    s.id::text                                                        AS id,
    s.status::text                                                    AS status,
    s.due_date                                                        AS due_date,
    s.next_due_date                                                   AS next_due_date,
    COALESCE(occ.open_count, 0)::bigint                                AS open_count,
    COALESCE(occ.principal_outstanding, 0)::bigint                     AS principal_outstanding,
    COALESCE(occ.paid, 0)::bigint                                      AS paid,
    COALESCE(occ.expected, 0)::bigint                                  AS expected,
    COALESCE(pn.penalty_outstanding, 0)::bigint                        AS penalty_outstanding,
    COALESCE(pn.penalty_applied, 0)::bigint                            AS penalty_applied,
    COALESCE(pn.penalty_waived, 0)::bigint                             AS penalty_waived,
    COALESCE(od.overdue_count, 0)::bigint                              AS overdue_count,
    COALESCE(od.overdue_principal, 0)::bigint                          AS overdue_principal
  FROM payment_schedules s
  LEFT JOIN (
    SELECT schedule_id,
           COUNT(*)::bigint                                             AS open_count,
           SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0))::bigint AS principal_outstanding,
           SUM(paid_minor - penalty_paid_minor)::bigint                  AS paid,
           SUM(amount_minor)::bigint                                    AS expected
    FROM schedule_occurrences
    WHERE status IN ('OPEN', 'PARTIALLY_PAID')
    GROUP BY schedule_id
  ) occ ON occ.schedule_id = s.id
  LEFT JOIN (
    SELECT schedule_id,
           SUM(GREATEST(penalty_minor - waived_minor - penalty_paid_minor, 0))::bigint AS penalty_outstanding,
           SUM(penalty_minor)::bigint                                                   AS penalty_applied,
           SUM(waived_minor)::bigint                                                    AS penalty_waived
    FROM schedule_occurrences
    WHERE penalty_minor > 0
    GROUP BY schedule_id
  ) pn ON pn.schedule_id = s.id
  LEFT JOIN (
    SELECT schedule_id,
           COUNT(*)::bigint AS overdue_count,
           SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0))::bigint AS overdue_principal
    FROM schedule_occurrences
    WHERE status IN ('OPEN', 'PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Africa/Addis_Ababa')::date
    GROUP BY schedule_id
  ) od ON od.schedule_id = s.id
`;

interface RawScheduleBalance {
  id: string;
  status: string;
  due_date: Date;
  next_due_date: Date | null;
  open_count: bigint;
  principal_outstanding: bigint;
  paid: bigint;
  expected: bigint;
  penalty_outstanding: bigint;
  penalty_applied: bigint;
  penalty_waived: bigint;
  overdue_count: bigint;
  overdue_principal: bigint;
}

export async function getScheduleBalance(scheduleId: string, tx?: Tx): Promise<ScheduleBalance | null> {
  const client = tx ?? prisma;
  const rows = await client.$queryRaw<RawScheduleBalance[]>`${Prisma.raw(SCHEDULE_BALANCE_SQL)} WHERE s.id = ${scheduleId}::uuid`;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    scheduleId: r.id,
    status: r.status,
    dueDate: toCalendarDate(r.due_date),
    nextDueDate: r.next_due_date ? toCalendarDate(r.next_due_date) : null,
    openCount: r.open_count,
    principalOutstanding: r.principal_outstanding,
    paid: r.paid,
    expected: r.expected,
    penaltyOutstanding: r.penalty_outstanding,
    penaltyApplied: r.penalty_applied,
    penaltyWaived: r.penalty_waived,
    overdueCount: r.overdue_count,
    overduePrincipal: r.overdue_principal,
    totalOutstanding: r.principal_outstanding + r.penalty_outstanding,
  };
}

export interface Totals {
  expectedPayments: bigint;
  /** Cash actually kept: excludes reversed payments and legacy CREDIT_APPLIED rows. */
  receivedPayments: bigint;
  outstandingPayments: bigint;
  overduePayments: bigint;
  /** Outstanding (principal + penalties) falling due today, Addis time. */
  dueTodayPayments: bigint;
  totalPenalties: bigint;
  penaltiesWaived: bigint;
  penaltyOutstanding: bigint;
  todayPayments: bigint;
  monthPayments: bigint;
  /** Payments reversed this month (returned to members) — not income. */
  monthRefunds: bigint;
  /** Member credit held — a liability, never counted as collected income. */
  creditBalance: bigint;
}

export async function getFinancialTotals(tx?: Tx): Promise<Totals> {
  const client = tx ?? prisma;
  const rows = await client.$queryRaw<
    Array<{
      expected_payments: bigint;
      received_payments: bigint;
      outstanding_payments: bigint;
      overdue_payments: bigint;
      due_today_payments: bigint;
      total_penalties: bigint;
      penalties_waived: bigint;
      penalty_outstanding: bigint;
      today_payments: bigint;
      month_payments: bigint;
      month_refunds: bigint;
      credit_balance: bigint;
    }>
  >`
    SELECT
      COALESCE((SELECT SUM(amount_minor) FROM schedule_occurrences WHERE status IN ('OPEN','PARTIALLY_PAID')), 0)::bigint AS expected_payments,
      COALESCE((SELECT SUM(amount_minor) FROM payments
                WHERE reversed_at IS NULL AND (type IS NULL OR type <> 'CREDIT_APPLIED')), 0)::bigint AS received_payments,
      COALESCE((SELECT SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0)) FROM schedule_occurrences WHERE status IN ('OPEN','PARTIALLY_PAID')), 0)::bigint AS outstanding_payments,
      COALESCE((SELECT SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0)) FROM schedule_occurrences
                WHERE status IN ('OPEN','PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Africa/Addis_Ababa')::date), 0)::bigint AS overdue_payments,
      COALESCE((SELECT SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0)
                          + GREATEST(penalty_minor - waived_minor - penalty_paid_minor, 0)) FROM schedule_occurrences
                WHERE status IN ('OPEN','PARTIALLY_PAID') AND due_date = (now() AT TIME ZONE 'Africa/Addis_Ababa')::date), 0)::bigint AS due_today_payments,
      COALESCE((SELECT SUM(amount_minor) FROM penalties WHERE status <> 'CANCELLED'), 0)::bigint AS total_penalties,
      COALESCE((SELECT SUM(waived_minor) FROM penalties WHERE status <> 'CANCELLED'), 0)::bigint AS penalties_waived,
      COALESCE((SELECT SUM(GREATEST(penalty_minor - waived_minor - penalty_paid_minor, 0)) FROM schedule_occurrences), 0)::bigint AS penalty_outstanding,
      COALESCE((SELECT SUM(amount_minor) FROM payments
                WHERE payment_date = (now() AT TIME ZONE 'Africa/Addis_Ababa')::date
                  AND reversed_at IS NULL AND (type IS NULL OR type <> 'CREDIT_APPLIED')), 0)::bigint AS today_payments,
      COALESCE((SELECT SUM(amount_minor) FROM payments
                WHERE payment_date >= date_trunc('month', (now() AT TIME ZONE 'Africa/Addis_Ababa')::date)::date
                  AND payment_date <= (now() AT TIME ZONE 'Africa/Addis_Ababa')::date
                  AND reversed_at IS NULL AND (type IS NULL OR type <> 'CREDIT_APPLIED')), 0)::bigint AS month_payments,
      COALESCE((SELECT SUM(amount_minor) FROM payments
                WHERE reversed_at >= date_trunc('month', (now() AT TIME ZONE 'Africa/Addis_Ababa')::date)::date), 0)::bigint AS month_refunds,
      COALESCE((SELECT SUM(credit_minor) FROM members), 0)::bigint AS credit_balance
  `;
  const r = rows[0];
  return {
    expectedPayments: r?.expected_payments ?? 0n,
    receivedPayments: r?.received_payments ?? 0n,
    outstandingPayments: r?.outstanding_payments ?? 0n,
    overduePayments: r?.overdue_payments ?? 0n,
    dueTodayPayments: r?.due_today_payments ?? 0n,
    totalPenalties: r?.total_penalties ?? 0n,
    penaltiesWaived: r?.penalties_waived ?? 0n,
    penaltyOutstanding: r?.penalty_outstanding ?? 0n,
    todayPayments: r?.today_payments ?? 0n,
    monthPayments: r?.month_payments ?? 0n,
    monthRefunds: r?.month_refunds ?? 0n,
    creditBalance: r?.credit_balance ?? 0n,
  };
}

export function nextDueOnOrAfter(occurrences: { dueDate: Date; status: string }[]): CalendarDate | null {
  const open = occurrences
    .filter((o) => o.status === 'OPEN' || o.status === 'PARTIALLY_PAID')
    .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  return open.length ? toCalendarDate(open[0].dueDate) : null;
}
