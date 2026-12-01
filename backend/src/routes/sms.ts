import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { calendarDate, phone, uuid } from '../middleware/schemas';
import * as smsService from '../services/smsService';

const router = Router();
router.use(requireAuth);

const ctx = (req: Request) => ({
  adminId: req.adminId!,
  ip: req.clientIp,
  userAgent: req.headers['user-agent'],
});

const sendSmsSchema = z.object({
  memberIds: z.array(uuid).optional(),
  allActive: z.boolean().optional(),
  rawPhone: phone.optional(),
  message: z.string().max(1000).optional(),
  templateKey: z.string().max(80).optional(),
  language: z.enum(['om', 'en']).optional(),
});

const updateTemplateSchema = z.object({
  body: z.string().min(1).max(1000).optional(),
  enabled: z.boolean().optional(),
  name: z.string().min(1).max(120).optional(),
});

const previewTemplateSchema = z.object({
  key: z.string().min(1),
  language: z.enum(['om', 'en']).default('om'),
  memberId: uuid.optional(),
});

router.get(
  '/logs',
  asyncHandler(async (req, res) => {
    const result = await smsService.listSmsLogs({
      memberId: (req.query.memberId as string) || undefined,
      status: (req.query.status as 'PENDING' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'CANCELLED') || undefined,
      messageType: (req.query.messageType as 'DUE_REMINDER' | 'DUE_TODAY' | 'OVERDUE' | 'PENALTY' | 'BALANCE_UPDATE' | 'PAYMENT_CONFIRMATION' | 'SCHEDULE_CHANGE' | 'MANUAL') || undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
    });
    ok(res, result);
  }),
);

router.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const from = (req.query.from as string) || undefined;
    const to = (req.query.to as string) || undefined;
    const result = await smsService.getSmsStats(
      from && calendarDate.safeParse(from).success ? from : undefined,
      to && calendarDate.safeParse(to).success ? to : undefined,
    );
    ok(res, result);
  }),
);

router.post(
  '/send',
  validateBody(sendSmsSchema),
  asyncHandler(async (req, res) => {
    const result = await smsService.sendManualSms(req.body, ctx(req));
    ok(res, result, 201);
  }),
);

router.get(
  '/templates',
  asyncHandler(async (req, res) => {
    const language = (req.query.language as string) || undefined;
    const result = await smsService.listTemplates(language);
    ok(res, result);
  }),
);

router.put(
  '/templates/:id',
  validateBody(updateTemplateSchema),
  asyncHandler(async (req, res) => {
    const result = await smsService.updateTemplate(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/templates/preview',
  validateBody(previewTemplateSchema),
  asyncHandler(async (req, res) => {
    const result = await smsService.previewTemplate(req.body.key, req.body.language, req.body.memberId);
    ok(res, result);
  }),
);

export default router;

