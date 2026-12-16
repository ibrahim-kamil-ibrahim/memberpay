import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { calendarDate, minorAmount, optionalMinorAmount, uuid } from '../middleware/schemas';
import * as scheduleService from '../services/scheduleService';

const router = Router();
router.use(requireAuth);

const ctx = (req: Request) => ({
  adminId: req.adminId!,
  ip: req.clientIp,
  userAgent: req.headers['user-agent'],
});

const customRecurrenceSchema = z.object({
  interval: z.number().int().min(1).max(365).optional(),
  unit: z.enum(['DAY', 'WEEK', 'MONTH']).optional(),
  daysOfMonth: z.array(z.number().int().min(1).max(31)).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).optional(),
  dates: z.array(calendarDate).optional(),
});

const createScheduleSchema = z.object({
  memberId: uuid,
  amountMinor: optionalMinorAmount.optional(),
  startDate: calendarDate,
  recurrenceType: z.enum(['ONE_TIME', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM', 'EXPLICIT_DATES']),
  intervalMonths: z.coerce.number().int().min(1).max(36).optional(),
  customRecurrence: customRecurrenceSchema.optional().nullable(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  endDate: calendarDate.optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  penaltyRuleId: uuid.optional().nullable(),
});

const updateScheduleSchema = z.object({
  amountMinor: optionalMinorAmount.optional(),
  startDate: calendarDate.optional(),
  dueDate: calendarDate.optional(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).optional(),
  endDate: calendarDate.optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  customRecurrence: customRecurrenceSchema.optional().nullable(),
  applyToFutureOccurrences: z.boolean().optional(),
  penaltyRuleId: uuid.optional().nullable(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.listSchedules({
      memberId: (req.query.memberId as string) || undefined,
      status: (req.query.status as 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED' | 'ALL') ?? undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
    });
    ok(res, result);
  }),
);

router.get(
  '/occurrences',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.listOccurrences({
      memberId: (req.query.memberId as string) || undefined,
      scheduleId: (req.query.scheduleId as string) || undefined,
      view: (req.query.view as 'upcoming' | 'overdue' | 'all' | 'open') ?? undefined,
      from: (req.query.from as string) || undefined,
      to: (req.query.to as string) || undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
    });
    ok(res, result);
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.getSchedule(req.params.id);
    ok(res, result);
  }),
);

router.post(
  '/',
  validateBody(createScheduleSchema),
  asyncHandler(async (req, res) => {
    const result = await scheduleService.createSchedule(
      {
        memberId: req.body.memberId,
        amountMinor: req.body.amountMinor,
        startDate: req.body.startDate,
        recurrenceType: req.body.recurrenceType,
        intervalMonths: req.body.intervalMonths,
        customRecurrence: req.body.customRecurrence ?? undefined,
        gracePeriodDays: req.body.gracePeriodDays,
        endDate: req.body.endDate ?? undefined,
        notes: req.body.notes ?? undefined,
        penaltyRuleId: req.body.penaltyRuleId ?? undefined,
      },
      ctx(req),
    );
    ok(res, result, 201);
  }),
);

router.put(
  '/:id',
  validateBody(updateScheduleSchema),
  asyncHandler(async (req, res) => {
    const result = await scheduleService.updateSchedule(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/pause',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.pauseSchedule(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/resume',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.resumeSchedule(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const result = await scheduleService.cancelSchedule(req.params.id, reason, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/occurrences/:id/not-paid',
  asyncHandler(async (req, res) => {
    const result = await scheduleService.markOccurrenceNotPaid(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/occurrences/:id/extend',
  validateBody(z.object({ graceUntil: calendarDate, reason: z.string().min(2).max(500) })),
  asyncHandler(async (req, res) => {
    const result = await scheduleService.grantOccurrenceExtension(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

export default router;
