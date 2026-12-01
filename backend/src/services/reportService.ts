import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import { prisma } from '../db/prisma';
import {
  addDays,
  CalendarDate,
  endOfMonth,
  endOfWeek,
  endOfYear,
  formatDate,
  isCalendarDate,
  startOfMonth,
  startOfWeek,
  startOfYear,
  todayIn,
} from '../lib/dates';
import { formatMinor } from '../lib/money';
import { errors } from '../lib/errors';
import { getSmsStats } from './smsService';
import type { PaymentMethod, Prisma } from '@prisma/client';

export type ReportPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export interface ReportQuery {
  period: ReportPeriod;
  from?: CalendarDate;
  to?: CalendarDate;
}

export interface ReportRange {
  period: ReportPeriod;
  from: CalendarDate;
  to: CalendarDate;
}

export function resolveRange(query: ReportQuery): ReportRange {
  const today = todayIn();
  switch (query.period) {
    case 'daily':
      return { period: 'daily', from: today, to: today };
    case 'weekly':
      return { period: 'weekly', from: startOfWeek(today), to: endOfWeek(today) };
    case 'monthly':
      return { period: 'monthly', from: startOfMonth(today), to: endOfMonth(today) };
    case 'yearly':
      return { period: 'yearly', from: startOfYear(today), to: endOfYear(today) };
    case 'custom': {
      if (!query.from || !query.to) throw errors.validation('Custom range requires both from and to dates');
      if (!isCalendarDate(query.from) || !isCalendarDate(query.to)) {
        throw errors.validation('Dates must be YYYY-MM-DD');
      }
      if (query.from > query.to) throw errors.validation('from must be on or before to');
      return { period: 'custom', from: query.from, to: query.to };
    }
    default:
      throw errors.validation('Unknown report period');
  }
}

const METHODS: PaymentMethod[] = ['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'OTHER'];

export interface FinancialReport {
  range: ReportRange;
  generatedAt: string;
  totals: {
    paymentsCollected: string;
    paymentsCount: number;
    partialPayments: number;
    outstandingBalance: string;
    overdueBalance: string;
    penaltiesApplied: string;
    penaltiesWaived: string;
    penaltyOutstanding: string;
    creditBalance: string;
    /** Cash actually received — penalties (paid or unpaid) are excluded. */
    collectedIncome: string;
  };
  byMethod: Array<{ method: string; totalMinor: string; count: number }>;
  daily: Array<{ date: CalendarDate; totalMinor: string; count: number }>;
  byMember: Array<{
    memberId: string;
    memberNumber: string;
    fullName: string;
    paidMinor: string;
    paymentCount: number;
    outstandingMinor: string;
  }>;
  penalties: {
    appliedCount: number;
    waivedCount: number;
    items: Array<{
      penaltyDate: CalendarDate;
      memberNumber: string;
      fullName: string;
      amountMinor: string;
      waivedMinor: string;
      status: string;
      method: string;
    }>;
  };
  sms: {
    total: number;
    byStatus: Record<string, number>;
    deliveredRate: number;
    providerDeliversLive: boolean;
  };
}

function rangeFilter(from: CalendarDate, to: CalendarDate): Prisma.PaymentWhereInput {
  return {
    paymentDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
  };
}

export async function buildReport(query: ReportQuery): Promise<FinancialReport> {
  const range = resolveRange(query);
  const filter = rangeFilter(range.from, range.to);

  const [payments, paymentSum, byMethod, daily, partialCount, penalties, waivedPenalties, outstandingRows, sms] =
    await Promise.all([
      prisma.payment.findMany({
        where: filter,
        include: { member: { select: { id: true, memberNumber: true, fullName: true } } },
        orderBy: { paymentDate: 'asc' },
        take: 5000,
      }),
      prisma.payment.aggregate({ _sum: { amountMinor: true }, _count: true, where: filter }),
      prisma.payment.groupBy({ by: ['method'], _count: true, _sum: { amountMinor: true }, where: filter }),
      prisma.$queryRaw<Array<{ day: Date; total: bigint; count: bigint }>>`
        SELECT payment_date AS day, SUM(amount_minor)::bigint AS total, COUNT(*)::bigint AS count
        FROM payments
        WHERE payment_date >= ${new Date(`${range.from}T00:00:00.000Z`)}
          AND payment_date <= ${new Date(`${range.to}T00:00:00.000Z`)}
        GROUP BY payment_date ORDER BY payment_date ASC`,
      prisma.payment.count({
        where: { ...filter, occurrence: { status: 'PARTIALLY_PAID' } },
      }),
      prisma.penalty.findMany({
        where: { createdAt: { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T23:59:59.999Z`) } },
        include: { member: { select: { memberNumber: true, fullName: true } } },
        orderBy: { penaltyDate: 'asc' },
        take: 2000,
      }),
      prisma.penalty.aggregate({
        _sum: { waivedMinor: true },
        _count: true,
        where: { status: { in: ['PARTIALLY_WAIVED', 'FULLY_WAIVED'] }, updatedAt: { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T23:59:59.999Z`) } },
      }),
      prisma.$queryRaw<Array<{ principal: bigint; penalty: bigint; credit: bigint; overdue: bigint }>>`
        SELECT
          COALESCE((SELECT SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0)) FROM schedule_occurrences WHERE status IN ('OPEN','PARTIALLY_PAID')), 0)::bigint AS principal,
          COALESCE((SELECT SUM(GREATEST(penalty_minor - waived_minor - penalty_paid_minor, 0)) FROM schedule_occurrences), 0)::bigint AS penalty,
          COALESCE((SELECT SUM(credit_minor) FROM members), 0)::bigint AS credit,
          COALESCE((SELECT SUM(GREATEST(amount_minor - (paid_minor - penalty_paid_minor), 0)) FROM schedule_occurrences
                    WHERE status IN ('OPEN','PARTIALLY_PAID') AND due_date < (now() AT TIME ZONE 'Africa/Addis_Ababa')::date), 0)::bigint AS overdue`,
      getSmsStats(range.from, range.to),
    ]);

  const methodTotals = new Map<string, { total: bigint; count: number }>();
  for (const m of byMethod) methodTotals.set(m.method, { total: m._sum.amountMinor ?? 0n, count: m._count });

  const byMemberMap = new Map<string, { memberNumber: string; fullName: string; paid: bigint; count: number }>();
  for (const p of payments) {
    const key = p.member.id;
    const entry = byMemberMap.get(key) ?? { memberNumber: p.member.memberNumber, fullName: p.member.fullName, paid: 0n, count: 0 };
    entry.paid += p.amountMinor;
    entry.count += 1;
    byMemberMap.set(key, entry);
  }

  const outstanding = outstandingRows[0];
  const penaltiesApplied = penalties.reduce((acc, p) => acc + p.amountMinor, 0n);

  return {
    range,
    generatedAt: new Date().toISOString(),
    totals: {
      paymentsCollected: (paymentSum._sum.amountMinor ?? 0n).toString(),
      paymentsCount: paymentSum._count,
      partialPayments: partialCount,
      outstandingBalance: (outstanding ? outstanding.principal + outstanding.penalty - outstanding.credit : 0n).toString(),
      overdueBalance: (outstanding?.overdue ?? 0n).toString(),
      penaltiesApplied: penaltiesApplied.toString(),
      penaltiesWaived: (waivedPenalties._sum.waivedMinor ?? 0n).toString(),
      penaltyOutstanding: (outstanding?.penalty ?? 0n).toString(),
      creditBalance: (outstanding?.credit ?? 0n).toString(),
      collectedIncome: (paymentSum._sum.amountMinor ?? 0n).toString(),
    },
    byMethod: METHODS.map((method) => ({
      method,
      totalMinor: (methodTotals.get(method)?.total ?? 0n).toString(),
      count: methodTotals.get(method)?.count ?? 0,
    })),
    daily: daily.map((d) => ({
      date: d.day.toISOString().slice(0, 10),
      totalMinor: d.total.toString(),
      count: Number(d.count),
    })),
    byMember: [...byMemberMap.entries()]
      .map(([id, e]) => ({
        memberId: id,
        memberNumber: e.memberNumber,
        fullName: e.fullName,
        paidMinor: e.paid.toString(),
        paymentCount: e.count,
        outstandingMinor: '0',
      }))
      .sort((a, b) => (BigInt(b.paidMinor) > BigInt(a.paidMinor) ? 1 : -1))
      .slice(0, 200),
    penalties: {
      appliedCount: penalties.length,
      waivedCount: waivedPenalties._count,
      items: penalties.slice(0, 500).map((p) => ({
        penaltyDate: p.penaltyDate.toISOString().slice(0, 10),
        memberNumber: p.member.memberNumber,
        fullName: p.member.fullName,
        amountMinor: p.amountMinor.toString(),
        waivedMinor: p.waivedMinor.toString(),
        status: p.status,
        method: p.method,
      })),
    },
    sms: {
      total: sms.total,
      byStatus: sms.byStatus,
      deliveredRate: sms.deliveredRate,
      providerDeliversLive: sms.providerDeliversLive,
    },
  };
}

function paymentIds(payments: Array<{ id: string }>): string[] {
  return payments.map((p) => p.id);
}

async function memberBalancesOfRange(_paymentIds: string[]): Promise<void> {
  // Outstanding balances are global (as of now), not period scoped.
  return undefined;
}

// ---------------------------------------------------------------------------
// PDF export
// ---------------------------------------------------------------------------

export function reportToPdf(report: FinancialReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: 'MembaPay Financial Report' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const money = (minor: string) => `${formatMinor(BigInt(minor))} ETB`;

    doc.fontSize(20).fillColor('#14213D').text('MembaPay', { align: 'center' });
    doc.moveDown(0.3);
    doc.fontSize(13).fillColor('#2563EB').text('Financial Report', { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor('#333333');
    doc.text(`Period: ${formatDate(report.range.from)} — ${formatDate(report.range.to)} (${report.range.period})`, {
      align: 'center',
    });
    doc.text(`Generated: ${new Date(report.generatedAt).toLocaleString('en-GB')}`, { align: 'center' });
    doc.moveDown(1);

    const section = (title: string): void => {
      doc.moveDown(0.6);
      doc.fontSize(13).fillColor('#14213D').text(title);
      doc.moveDown(0.3);
      doc.fontSize(10).fillColor('#333333');
    };

    const row = (label: string, value: string): void => {
      doc.text(`${label}: ${value}`, { indent: 10 });
    };

    section('Summary');
    row('Payments collected', money(report.totals.paymentsCollected));
    row('Number of payments', String(report.totals.paymentsCount));
    row('Partial payments', String(report.totals.partialPayments));
    row('Outstanding balance', money(report.totals.outstandingBalance));
    row('Overdue balance', money(report.totals.overdueBalance));
    row('Penalties applied (not income)', money(report.totals.penaltiesApplied));
    row('Penalties waived', money(report.totals.penaltiesWaived));
    row('Member credit balance', money(report.totals.creditBalance));

    section('Payments by method');
    for (const m of report.byMethod) {
      if (m.count > 0) row(`${m.method.replace('_', ' ')}`, `${money(m.totalMinor)} (${m.count})`);
    }

    section('Daily collection');
    for (const d of report.daily.slice(0, 62)) {
      doc.text(`${formatDate(d.date)}: ${money(d.totalMinor)} (${d.count} payment(s))`, { indent: 10 });
    }

    section('Top members by collection');
    for (const m of report.byMember.slice(0, 25)) {
      doc.text(`${m.memberNumber} — ${m.fullName}: ${money(m.paidMinor)} (${m.paymentCount})`, { indent: 10 });
    }

    section('Penalties in period');
    for (const p of report.penalties.items.slice(0, 40)) {
      doc.text(
        `${formatDate(p.penaltyDate)} — ${p.memberNumber} ${p.fullName}: ${money(p.amountMinor)} (waived ${money(p.waivedMinor)}, ${p.status})`,
        { indent: 10 },
      );
    }

    section('SMS delivery');
    row('Messages in period', String(report.sms.total));
    row('Delivery rate', `${report.sms.deliveredRate}%`);
    row('Live carrier delivery', report.sms.providerDeliversLive ? 'Configured' : 'NOT configured (console adapter)');
    for (const [status, count] of Object.entries(report.sms.byStatus)) row(status, String(count));

    doc.moveDown(1);
    doc.fontSize(8).fillColor('#777777').text(
      'Unpaid penalties and outstanding balances are receivables — they are never counted as collected income.',
      { align: 'center' },
    );

    doc.end();
  });
}

// ---------------------------------------------------------------------------
// Excel export
// ---------------------------------------------------------------------------

export function reportToExcel(report: FinancialReport): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'MembaPay';
  workbook.created = new Date();

  const money = (minor: string): number => Number(BigInt(minor)) / 100;

  // Sheet 1 — summary
  const summary = workbook.addWorksheet('Summary');
  summary.columns = [
    { header: 'Metric', key: 'metric', width: 40 },
    { header: 'Value', key: 'value', width: 25 },
  ];
  summary.getRow(1).font = { bold: true };
  const metrics: Array<[string, number | string]> = [
    ['Period', `${report.range.from} to ${report.range.to} (${report.range.period})`],
    ['Payments collected (ETB)', money(report.totals.paymentsCollected)],
    ['Number of payments', report.totals.paymentsCount],
    ['Partial payments', report.totals.partialPayments],
    ['Outstanding balance (ETB)', money(report.totals.outstandingBalance)],
    ['Overdue balance (ETB)', money(report.totals.overdueBalance)],
    ['Penalties applied (ETB, not income)', money(report.totals.penaltiesApplied)],
    ['Penalties waived (ETB)', money(report.totals.penaltiesWaived)],
    ['Member credit (ETB)', money(report.totals.creditBalance)],
    ['SMS messages', report.sms.total],
    ['SMS delivery rate (%)', report.sms.deliveredRate],
    ['Live carrier delivery', report.sms.providerDeliversLive ? 'Configured' : 'Not configured'],
  ];
  for (const [metric, value] of metrics) summary.addRow({ metric, value });

  // Sheet 2 — payments by day
  const daily = workbook.addWorksheet('Daily collection');
  daily.columns = [
    { header: 'Date', key: 'date', width: 16 },
    { header: 'Amount (ETB)', key: 'amount', width: 18 },
    { header: 'Payments', key: 'count', width: 12 },
  ];
  daily.getRow(1).font = { bold: true };
  for (const d of report.daily) daily.addRow({ date: d.date, amount: money(d.totalMinor), count: d.count });

  // Sheet 3 — by method
  const methodSheet = workbook.addWorksheet('Payment methods');
  methodSheet.columns = [
    { header: 'Method', key: 'method', width: 20 },
    { header: 'Amount (ETB)', key: 'amount', width: 18 },
    { header: 'Count', key: 'count', width: 12 },
  ];
  methodSheet.getRow(1).font = { bold: true };
  for (const m of report.byMethod) methodSheet.addRow({ method: m.method, amount: money(m.totalMinor), count: m.count });

  // Sheet 4 — members
  const members = workbook.addWorksheet('Members');
  members.columns = [
    { header: 'Member number', key: 'number', width: 18 },
    { header: 'Name', key: 'name', width: 30 },
    { header: 'Paid (ETB)', key: 'paid', width: 16 },
    { header: 'Payments', key: 'count', width: 12 },
  ];
  members.getRow(1).font = { bold: true };
  for (const m of report.byMember) {
    members.addRow({ number: m.memberNumber, name: m.fullName, paid: money(m.paidMinor), count: m.paymentCount });
  }

  // Sheet 5 — penalties
  const penaltySheet = workbook.addWorksheet('Penalties');
  penaltySheet.columns = [
    { header: 'Date', key: 'date', width: 14 },
    { header: 'Member number', key: 'number', width: 18 },
    { header: 'Name', key: 'name', width: 28 },
    { header: 'Amount (ETB)', key: 'amount', width: 16 },
    { header: 'Waived (ETB)', key: 'waived', width: 16 },
    { header: 'Status', key: 'status', width: 18 },
  ];
  penaltySheet.getRow(1).font = { bold: true };
  for (const p of report.penalties.items) {
    penaltySheet.addRow({
      date: p.penaltyDate,
      number: p.memberNumber,
      name: p.fullName,
      amount: money(p.amountMinor),
      waived: money(p.waivedMinor),
      status: p.status,
    });
  }

  // Sheet 6 — SMS
  const smsSheet = workbook.addWorksheet('SMS');
  smsSheet.columns = [
    { header: 'Status', key: 'status', width: 20 },
    { header: 'Count', key: 'count', width: 12 },
  ];
  smsSheet.getRow(1).font = { bold: true };
  for (const [status, count] of Object.entries(report.sms.byStatus)) smsSheet.addRow({ status, count });

  return workbook.xlsx.writeBuffer().then((buf) => Buffer.from(buf as ArrayBuffer));
}

export { addDays };
