import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import * as memberService from '../services/memberService';
import * as memberStatementService from '../services/memberStatementService';
import * as smsService from '../services/smsService';
import { calendarDate, optionalMinorAmount, phone } from '../middleware/schemas';
import { errors } from '../lib/errors';

const router = Router();
router.use(requireAuth);

const ctx = (req: Request) => ({ adminId: req.adminId!, ip: req.clientIp });

const createMemberSchema = z.object({
  fullName: z.string().min(2).max(120),
  phoneNumber: phone,
  alternativePhoneNumber: phone.optional().nullable(),
  address: z.string().max(300).optional().nullable(),
  defaultAmountMinor: optionalMinorAmount.optional().nullable(),
  preferredLanguage: z.enum(['om', 'en']).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  notes: z.string().max(1000).optional().nullable(),
});

const updateMemberSchema = z.object({
  fullName: z.string().min(2).max(120).optional(),
  phoneNumber: phone.optional(),
  alternativePhoneNumber: phone.optional().nullable(),
  address: z.string().max(300).optional().nullable(),
  defaultAmountMinor: optionalMinorAmount.optional().nullable(),
  preferredLanguage: z.enum(['om', 'en']).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  notes: z.string().max(1000).optional().nullable(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = {
      search: (req.query.q as string) || (req.query.search as string) || undefined,
      status: (req.query.status as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' | 'ALL') ?? undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
      sortBy: (req.query.sortBy as 'fullName' | 'memberNumber' | 'registeredAt' | 'status') ?? undefined,
      sortDir: (req.query.sortDir as 'asc' | 'desc') ?? undefined,
    };
    const result = await memberService.listMembers(query);
    ok(res, result);
  }),
);

router.get(
  '/search',
  asyncHandler(async (req, res) => {
    const term = (req.query.q as string) ?? '';
    const limit = Number(req.query.limit) || 20;
    const result = await memberService.searchMembers(term, limit);
    ok(res, result);
  }),
);

router.post(
  '/search',
  asyncHandler(async (req, res) => {
    const result = await memberService.searchMembers(
      String(req.body?.term ?? ''),
      Number(req.body?.limit) || 20,
    );
    ok(res, result);
  }),
);

router.get(
  '/duplicates',
  asyncHandler(async (_req, res) => {
    const result = await memberService.findDuplicatePhones();
    ok(res, result);
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const result = await memberService.getMember(req.params.id);
    ok(res, result);
  }),
);

router.get(
  '/:id/summary',
  asyncHandler(async (req, res) => {
    const result = await memberService.getMemberSummary(req.params.id);
    ok(res, result);
  }),
);

router.post(
  '/:id/summary',
  asyncHandler(async (req, res) => {
    const result = await memberService.getMemberSummary(req.params.id);
    ok(res, result);
  }),
);

const statementQuerySchema = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional(),
});

router.get(
  '/:id/statement',
  asyncHandler(async (req, res) => {
    const parsed = statementQuerySchema.safeParse({ from: req.query.from, to: req.query.to });
    if (!parsed.success) throw errors.validation('Invalid statement date range');
    const result = await memberStatementService.getMemberStatement(req.params.id, parsed.data);
    ok(res, result);
  }),
);

const smsHistoryQuerySchema = z.object({
  status: z.enum(['PENDING', 'QUEUED', 'SENT', 'DELIVERED', 'SIMULATED', 'FAILED', 'CANCELLED']).optional(),
  messageType: z
    .enum([
      'DUE_REMINDER',
      'DUE_TODAY',
      'OVERDUE',
      'PENALTY',
      'BALANCE_UPDATE',
      'PAYMENT_CONFIRMATION',
      'ADVANCE_CONFIRMATION',
      'SCHEDULE_CHANGE',
      'MANUAL',
    ])
    .optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

router.get(
  '/:id/sms',
  asyncHandler(async (req, res) => {
    if (!(await memberService.memberExists(req.params.id))) throw errors.notFound('Member not found');
    const parsed = smsHistoryQuerySchema.safeParse(req.query);
    if (!parsed.success) throw errors.validation('Invalid SMS history query');
    const result = await smsService.listSmsLogs({ memberId: req.params.id, ...parsed.data });
    ok(res, result);
  }),
);

router.post(
  '/',
  validateBody(createMemberSchema),
  asyncHandler(async (req, res) => {
    const result = await memberService.createMember(
      {
        fullName: req.body.fullName.trim(),
        phoneNumber: req.body.phoneNumber,
        alternativePhoneNumber: req.body.alternativePhoneNumber ?? undefined,
        address: req.body.address?.trim() ?? undefined,
        defaultAmountMinor: req.body.defaultAmountMinor ?? null,
        preferredLanguage: req.body.preferredLanguage ?? 'om',
        status: req.body.status ?? 'ACTIVE',
        notes: req.body.notes?.trim() ?? undefined,
      },
      ctx(req),
    );
    ok(res, result, 201);
  }),
);

router.put(
  '/:id',
  validateBody(updateMemberSchema),
  asyncHandler(async (req, res) => {
    const result = await memberService.updateMember(req.params.id, req.body, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/archive',
  asyncHandler(async (req, res) => {
    const result = await memberService.archiveMember(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.post(
  '/:id/restore',
  asyncHandler(async (req, res) => {
    const result = await memberService.restoreMember(req.params.id, ctx(req));
    ok(res, result);
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await memberService.deleteMember(req.params.id, ctx(req));
    ok(res, { deleted: true });
  }),
);

router.post(
  '/:id/delete',
  asyncHandler(async (req, res) => {
    await memberService.deleteMember(req.params.id, ctx(req));
    ok(res, { deleted: true });
  }),
);

export default router;
