import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { penaltyScanLimiter } from '../middleware/rateLimit';
import { validateBody } from '../middleware/validate';
import { calendarDate, minorAmount, optionalMinorAmount, uuid } from '../middleware/schemas';
import * as penaltyService from '../services/penaltyService';

const router = Router();
router.use(requireAuth);

const ctx = (req: Request) => ({
  adminId: req.adminId!,
  ip: req.clientIp,
  userAgent: req.headers['user-agent'],
});

const waiveSchema = z.object({
  amountMinor: optionalMinorAmount.optional(),
  waiveAll: z.boolean().optional(),
  reason: z.string().min(2).max(500),
});

const manualPenaltySchema = z.object({
  scheduleId: uuid,
  occurrenceId: uuid.optional(),
  amountMinor: minorAmount,
  reason: z.string().min(2).max(500),
  penaltyDate: calendarDate.optional(),
});

const ruleSchema = z.object({
  name: z.string().min(2).max(120),
  method: z.enum(['NONE', 'FIXED_DAILY', 'PROGRESSIVE_DAILY', 'CUSTOM_RULE', 'FIXED_ONE_TIME']),
  enabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  maxPenaltyMinor: optionalMinorAmount.optional().nullable(),
  penaltyStartDate: calendarDate.optional().nullable(),
  frequency: z.enum(['DAILY', 'WEEKLY', 'ONCE']).optional(),
  params: z.record(z.unknown()).default({}),
  effectiveFrom: calendarDate.optional(),
  notes: z.string().max(1000).optional().nullable(),
});

const previewSchema = z.object({
  ruleId: uuid.optional(),
  occurrenceId: uuid.optional(),
  dueDate: calendarDate.optional(),
  today: calendarDate.optional(),
  // inline (unsaved) rule — method + params travel together
  name: z.string().min(2).max(120).optional(),
  method: z.enum(['NONE', 'FIXED_DAILY', 'PROGRESSIVE_DAILY', 'CUSTOM_RULE', 'FIXED_ONE_TIME']).optional(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  maxPenaltyMinor: optionalMinorAmount.optional().nullable(),
  penaltyStartDate: calendarDate.optional().nullable(),
  frequency: z.enum(['DAILY', 'WEEKLY', 'ONCE']).optional(),
  params: z.record(z.unknown()).optional(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.listPenalties({
      memberId: (req.query.memberId as string) || undefined,
      scheduleId: (req.query.scheduleId as string) || undefined,
      status: (req.query.status as 'APPLIED' | 'PARTIALLY_WAIVED' | 'FULLY_WAIVED' | 'CANCELLED') || undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
    });
    ok(res, result);
  }),
);

router.get(
  '/rules',
  asyncHandler(async (_req, res) => {
    const result = await penaltyService.listPenaltyRules();
    ok(res, result);
  }),
);

router.get(
  '/rules/:id',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.getPenaltyRule(req.params.id);
    ok(res, result);
  }),
);

router.post(
  '/rules/preview',
  validateBody(previewSchema),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.previewPenaltyRule({
      ruleId: req.body.ruleId,
      occurrenceId: req.body.occurrenceId,
      dueDate: req.body.dueDate,
      today: req.body.today,
      name: req.body.name,
      method: req.body.method,
      gracePeriodDays: req.body.gracePeriodDays,
      maxPenaltyMinor: req.body.maxPenaltyMinor ?? null,
      penaltyStartDate: req.body.penaltyStartDate ?? null,
      frequency: req.body.frequency,
      params: req.body.params,
    });
    ok(res, result);
  }),
);

router.post(
  '/rules/:id/activate',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.setPenaltyRuleEnabled(req.params.id, true, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/rules/:id/deactivate',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.setPenaltyRuleEnabled(req.params.id, false, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/rules/:id/restore',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.restorePenaltyRule(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.delete(
  '/rules/:id',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.deletePenaltyRule(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/rules',
  validateBody(ruleSchema),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.createPenaltyRule(
      {
        name: req.body.name,
        method: req.body.method,
        enabled: req.body.enabled,
        isDefault: req.body.isDefault,
        gracePeriodDays: req.body.gracePeriodDays,
        maxPenaltyMinor: req.body.maxPenaltyMinor ?? undefined,
        penaltyStartDate: req.body.penaltyStartDate ?? undefined,
        frequency: req.body.frequency,
        params: req.body.params ?? {},
        effectiveFrom: req.body.effectiveFrom,
        notes: req.body.notes ?? undefined,
      },
      ctx(req),
    );
    ok(res, result, 201);
  }),
);

router.put(
  '/rules/:id',
  validateBody(ruleSchema.partial()),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.updatePenaltyRule(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/manual',
  validateBody(manualPenaltySchema),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.addManualPenalty(req.body, ctx(req));
    ok(res, result, 201);
  }),
);

router.post(
  '/run-scan',
  penaltyScanLimiter,
  asyncHandler(async (_req, res) => {
    const result = await penaltyService.applyPenaltiesForAllSchedules();
    ok(res, {
      created: result.created,
      amountsMinor: result.amounts.toString(),
      schedules: result.schedules,
    });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const result = await penaltyService.getPenalty(req.params.id);
    ok(res, result);
  }),
);

router.post(
  '/:id/waive',
  validateBody(waiveSchema),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.waivePenalty(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/cancel',
  validateBody(z.object({ reason: z.string().min(2).max(500) })),
  asyncHandler(async (req, res) => {
    const result = await penaltyService.cancelPenalty(req.params.id, req.body.reason, ctx(req));
    ok(res, result);
  }),
);

export default router;

