import { Router } from 'express';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { exportLimiter } from '../middleware/rateLimit';
import { z } from 'zod';
import * as reportService from '../services/reportService';
import { calendarDate } from '../middleware/schemas';
import { errors } from '../lib/errors';
import { recordAudit } from '../services/auditService';

const router = Router();
router.use(requireAuth);

function parseReportQuery(query: Record<string, unknown>): reportService.ReportQuery {
  const period = (['daily', 'weekly', 'monthly', 'yearly', 'custom'].includes(String(query.period))
    ? String(query.period)
    : 'monthly') as reportService.ReportPeriod;
  return {
    period,
    from: typeof query.from === 'string' && query.from ? query.from : undefined,
    to: typeof query.to === 'string' && query.to ? query.to : undefined,
  };
}

const statementQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
});

function parseStatementQuery(query: Record<string, unknown>): { from?: string; to?: string } {
  const parsed = statementQuerySchema.safeParse({ from: query.from, to: query.to });
  if (!parsed.success) throw errors.validation('Invalid statement date range');
  return parsed.data;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const report = await reportService.buildReport(parseReportQuery(req.query as Record<string, unknown>));
    ok(res, report);
  }),
);

router.get(
  '/export/pdf',
  exportLimiter,
  asyncHandler(async (req, res) => {
    const query = parseReportQuery(req.query as Record<string, unknown>);
    const report = await reportService.buildReport(query);
    const buffer = await reportService.reportToPdf(report);
    await recordAudit({
      adminId: req.adminId!,
      action: 'REPORT_EXPORTED',
      entityType: 'report',
      entityId: `financial-pdf-${report.range.from}-${report.range.to}`,
      metadata: { format: 'pdf', kind: 'financial', ...report.range },
      ip: req.clientIp,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="membapay-report-${report.range.from}-to-${report.range.to}.pdf"`);
    res.send(buffer);
  }),
);

router.get(
  '/export/excel',
  exportLimiter,
  asyncHandler(async (req, res) => {
    const query = parseReportQuery(req.query as Record<string, unknown>);
    const report = await reportService.buildReport(query);
    const buffer = await reportService.reportToExcel(report);
    await recordAudit({
      adminId: req.adminId!,
      action: 'REPORT_EXPORTED',
      entityType: 'report',
      entityId: `financial-excel-${report.range.from}-${report.range.to}`,
      metadata: { format: 'excel', kind: 'financial', ...report.range },
      ip: req.clientIp,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="membapay-report-${report.range.from}-to-${report.range.to}.xlsx"`);
    res.send(buffer);
  }),
);

router.get(
  '/statement/:memberId/export/pdf',
  exportLimiter,
  asyncHandler(async (req, res) => {
    const query = parseStatementQuery(req.query as Record<string, unknown>);
    const statement = await reportService.getMemberStatementExport(req.params.memberId, query);
    const buffer = await reportService.statementToPdf(statement);
    await recordAudit({
      adminId: req.adminId!,
      action: 'REPORT_EXPORTED',
      entityType: 'member_statement',
      entityId: statement.member.id,
      metadata: { format: 'pdf', kind: 'statement', from: statement.from, to: statement.to },
      ip: req.clientIp,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="membapay-statement-${statement.member.memberNumber}-${statement.from ?? 'start'}-to-${statement.to ?? 'today'}.pdf"`,
    );
    res.send(buffer);
  }),
);

router.get(
  '/statement/:memberId/export/excel',
  exportLimiter,
  asyncHandler(async (req, res) => {
    const query = parseStatementQuery(req.query as Record<string, unknown>);
    const statement = await reportService.getMemberStatementExport(req.params.memberId, query);
    const buffer = await reportService.statementToExcel(statement);
    await recordAudit({
      adminId: req.adminId!,
      action: 'REPORT_EXPORTED',
      entityType: 'member_statement',
      entityId: statement.member.id,
      metadata: { format: 'excel', kind: 'statement', from: statement.from, to: statement.to },
      ip: req.clientIp,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="membapay-statement-${statement.member.memberNumber}-${statement.from ?? 'start'}-to-${statement.to ?? 'today'}.xlsx"`,
    );
    res.send(buffer);
  }),
);

export default router;
