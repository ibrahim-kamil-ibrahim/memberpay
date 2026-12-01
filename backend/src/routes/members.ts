import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import * as memberService from '../services/memberService';
import { optionalMinorAmount, phone } from '../middleware/schemas';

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
