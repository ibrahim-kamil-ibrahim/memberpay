import { prisma } from '../db/prisma';
import { addDays, CalendarDate, endOfMonth, monthKey, startOfMonth, todayIn, toCalendarDate } from '../lib/dates';
import { getFinancialTotals } from './balanceService';
import { getSmsStats } from './smsService';
import { toPaymentDto } from './paymentService';
import { occurrenceToDto } from './scheduleService';
import type { Prisma } from '@prisma/client';

export async function getDashboard(): Promise<Record<string, unknown>> {
  const today = todayIn();
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const in7 = new Date(`${addDays(today, 7)}T00:00:00.000Z`);

  const [
    totals,
    memberCounts,
    dueToday,
    upcoming,
    overdueOccurrences,
    recentPayments,
    recentSms,
    collectionData,
    monthlyData,
    methodData,
    penaltyStats,
  ] = await Promise.all([
    getFinancialTotals(),
    prisma.member.groupBy({ by: ['status'], _count: true }),
    getOccurrencesDue(todayDate, todayDate),
    getOccurrencesDue(todayDate, in7),
    getOverdueOccurrences(todayDate),
    prisma.payment.findMany({
      where: { reversedAt: null, OR: [{ type: null }, { type: { not: 'CREDIT_APPLIED' } }] },
      orderBy: { createdAt: 'desc' },
      take: 8,
      include: { member: { select: { fullName: true, memberNumber: true } } },
    }),
    prisma.smsLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 8,
      include: { member: { select: { fullName: true } } },
    }),
    collectionSeries(),
    monthlySeries(),
    methodSeries(),
    prisma.penalty.aggregate({
      _sum: { amountMinor: true, waivedMinor: true },
      _count: true,
      where: { status: { not: 'CANCELLED' } },
    }),
  ]);

  const byStatus: Record<string, number> = {};
  for (const row of memberCounts) byStatus[row.status] = row._count;

  return {
    generatedAt: new Date().toISOString(),
    date: today,
    members: {
      total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      active: byStatus.ACTIVE ?? 0,
      inactive: byStatus.INACTIVE ?? 0,
      archived: byStatus.ARCHIVED ?? 0,
    },
    finances: {
      expectedPayments: totals.expectedPayments.toString(),
      receivedPayments: totals.receivedPayments.toString(),
      outstandingPayments: totals.outstandingPayments.toString(),
      overduePayments: totals.overduePayments.toString(),
      dueTodayPayments: totals.dueTodayPayments.toString(),
      totalPenalties: totals.totalPenalties.toString(),
      penaltiesWaived: totals.penaltiesWaived.toString(),
      penaltyOutstanding: totals.penaltyOutstanding.toString(),
      todayPayments: totals.todayPayments.toString(),
      monthPayments: totals.monthPayments.toString(),
      monthRefunds: totals.monthRefunds.toString(),
      creditBalance: totals.creditBalance.toString(),
      /** Alias: member credit is money we owe back — a liability, not income. */
      creditLiability: totals.creditBalance.toString(),
      // Unpaid penalties are deliberately NOT counted as collected income.
      collectedIncome: totals.receivedPayments.toString(),
    },
    penalties: {
      count: penaltyStats._count,
      applied: (penaltyStats._sum.amountMinor ?? 0n).toString(),
      waived: (penaltyStats._sum.waivedMinor ?? 0n).toString(),
    },
    dueToday: dueToday.map(occurrenceToDto),
    dueTodayPrompts: dueToday.filter((o) => !o.markedOverdueAt).map(occurrenceToDto),
    upcoming: upcoming.map(occurrenceToDto),
    overdue: overdueOccurrences.map(occurrenceToDto),
    recentPayments: recentPayments.map(toPaymentDto),
    recentSms: recentSms.map((s) => ({
      id: s.id,
      memberName: s.member?.fullName ?? null,
      recipient: s.recipient,
      messageType: s.messageType,
      status: s.status,
      provider: s.provider,
      createdAt: s.createdAt.toISOString(),
    })),
    charts: {
      collection: collectionData,
      monthly: monthlyData,
      methods: methodData,
    },
    sms: await getSmsStats(addDays(today, -30), today),
  };
}

async function getOccurrencesDue(from: Date, to: Date) {
  return prisma.scheduleOccurrence.findMany({
    where: {
      status: { in: ['OPEN', 'PARTIALLY_PAID'] },
      dueDate: { gte: from, lte: to },
      member: { status: 'ACTIVE' },
      schedule: { status: 'ACTIVE' },
    },
    orderBy: { dueDate: 'asc' },
    take: 25,
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
}

async function getOverdueOccurrences(todayDate: Date) {
  return prisma.scheduleOccurrence.findMany({
    where: {
      status: { in: ['OPEN', 'PARTIALLY_PAID'] },
      OR: [{ dueDate: { lt: todayDate } }, { markedOverdueAt: { not: null } }],
      member: { status: 'ACTIVE' },
      schedule: { status: 'ACTIVE' },
    },
    orderBy: { dueDate: 'asc' },
    take: 25,
    include: { member: { select: { fullName: true, memberNumber: true } } },
  });
}

/** Daily collection for the last 30 days (bar chart) — kept cash only. */
async function collectionSeries(): Promise<Array<{ date: CalendarDate; totalMinor: string }>> {
  const today = todayIn();
  const from = addDays(today, -29);
  const rows = await prisma.$queryRaw<Array<{ day: Date; total: bigint }>>`
    SELECT payment_date AS day, COALESCE(SUM(amount_minor), 0)::bigint AS total
    FROM payments
    WHERE payment_date >= ${new Date(`${from}T00:00:00.000Z`)}
      AND reversed_at IS NULL
      AND (type IS NULL OR type <> 'CREDIT_APPLIED')
    GROUP BY payment_date
    ORDER BY payment_date ASC`;

  const map = new Map<string, bigint>();
  for (const r of rows) map.set(toCalendarDate(r.day), r.total);

  const out: Array<{ date: CalendarDate; totalMinor: string }> = [];
  for (let i = 0; i < 30; i++) {
    const date = addDays(from, i);
    out.push({ date, totalMinor: (map.get(date) ?? 0n).toString() });
  }
  return out;
}

/** Monthly collection for the last 12 months (line/area chart) — kept cash only. */
async function monthlySeries(): Promise<Array<{ month: string; totalMinor: string; count: number }>> {
  const today = todayIn();
  const rows = await prisma.$queryRaw<Array<{ month: string; total: bigint; count: bigint }>>`
    SELECT to_char(payment_date, 'YYYY-MM') AS month,
           COALESCE(SUM(amount_minor), 0)::bigint AS total,
           COUNT(*)::bigint AS count
    FROM payments
    WHERE payment_date >= ${new Date(`${startOfMonth(addMonthsSafe(today, -11))}T00:00:00.000Z`)}
      AND reversed_at IS NULL
      AND (type IS NULL OR type <> 'CREDIT_APPLIED')
    GROUP BY 1
    ORDER BY 1 ASC`;

  const map = new Map<string, { total: bigint; count: number }>();
  for (const r of rows) map.set(r.month, { total: r.total, count: Number(r.count) });

  const out: Array<{ month: string; totalMinor: string; count: number }> = [];
  for (let i = 11; i >= 0; i--) {
    const month = monthKey(addMonthsSafe(today, -i));
    const entry = map.get(month);
    out.push({ month, totalMinor: (entry?.total ?? 0n).toString(), count: entry?.count ?? 0 });
  }
  return out;
}

/** Cash collection by payment method for the last 30 days (donut chart). */
async function methodSeries(): Promise<Array<{ method: string; totalMinor: string; count: number }>> {
  const today = todayIn();
  const from = addDays(today, -29);
  const rows = await prisma.$queryRaw<Array<{ method: string; total: bigint; count: bigint }>>`
    SELECT method::text AS method, COALESCE(SUM(amount_minor), 0)::bigint AS total, COUNT(*)::bigint AS count
    FROM payments
    WHERE payment_date >= ${new Date(`${from}T00:00:00.000Z`)}
      AND reversed_at IS NULL
      AND (type IS NULL OR type <> 'CREDIT_APPLIED')
    GROUP BY method
    ORDER BY total DESC`;
  return rows.map((r) => ({ method: r.method, totalMinor: r.total.toString(), count: Number(r.count) }));
}

function addMonthsSafe(cd: CalendarDate, months: number): CalendarDate {
  const [y, m, d] = cd.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export type { Prisma };
export { endOfMonth };
