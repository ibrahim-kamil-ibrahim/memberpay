import { Router } from 'express';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import * as reportService from '../services/reportService';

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

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const report = await reportService.buildReport(parseReportQuery(req.query as Record<string, unknown>));
    ok(res, report);
  }),
);

router.get(
  '/export/pdf',
  asyncHandler(async (req, res) => {
    const report = await reportService.buildReport(parseReportQuery(req.query as Record<string, unknown>));
    const buffer = await reportService.reportToPdf(report);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="membapay-report-${report.range.from}-to-${report.range.to}.pdf"`);
    res.send(buffer);
  }),
);

router.get(
  '/export/excel',
  asyncHandler(async (req, res) => {
    const report = await reportService.buildReport(parseReportQuery(req.query as Record<string, unknown>));
    const buffer = await reportService.reportToExcel(report);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="membapay-report-${report.range.from}-to-${report.range.to}.xlsx"`);
    res.send(buffer);
  }),
);

export default router;
