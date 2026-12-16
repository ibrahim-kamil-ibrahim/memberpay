import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { calendarDate, minorAmount, uuid } from '../middleware/schemas';
import * as paymentService from '../services/paymentService';

const router = Router();
router.use(requireAuth);

const ctx = (req: Request) => ({
  adminId: req.adminId!,
  ip: req.clientIp,
  userAgent: req.headers['user-agent'],
});

const recordPaymentSchema = z.object({
  memberId: uuid,
  scheduleId: uuid.optional().nullable(),
  occurrenceId: uuid.optional().nullable(),
  amountMinor: minorAmount,
  paymentDate: calendarDate.optional(),
  method: z.enum(['CASH', 'BANK_TRANSFER', 'MOBILE_MONEY', 'OTHER']),
  methodCustom: z.string().min(1).max(60).optional().nullable(),
  transactionReference: z.string().min(1).max(100).optional().nullable(),
  allocationMode: z.enum(['OLDEST', 'MANUAL', 'CREDIT']).optional(),
  occurrenceIds: z.array(uuid).max(500).optional(),
  receiptNumber: z.string().max(64).optional().nullable(),
  idempotencyKey: z.string().max(128).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  sendConfirmationSms: z.boolean().optional(),
});

const applyCreditSchema = z.object({
  memberId: uuid,
  amountMinor: minorAmount.optional(),
});

const reversePaymentSchema = z.object({
  reason: z.string().min(2).max(500),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const result = await paymentService.listPayments({
      memberId: (req.query.memberId as string) || undefined,
      scheduleId: (req.query.scheduleId as string) || undefined,
      method: (req.query.method as 'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'OTHER') || undefined,
      type: (req.query.type as 'FULL' | 'PARTIAL' | 'ADVANCE' | 'OVERPAYMENT' | 'CREDIT_APPLIED') || undefined,
      reversed:
        req.query.reversed === 'true' ? true : req.query.reversed === 'false' ? false : undefined,
      from: (req.query.from as string) || undefined,
      to: (req.query.to as string) || undefined,
      page: Number(req.query.page) || undefined,
      pageSize: Number(req.query.pageSize) || undefined,
    });
    ok(res, result);
  }),
);

router.get(
  '/member/:memberId',
  asyncHandler(async (req, res) => {
    const limit = Number(req.query.limit) || 100;
    const result = await paymentService.getMemberPaymentHistory(req.params.memberId, limit);
    ok(res, result);
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const result = await paymentService.getPayment(req.params.id);
    ok(res, result);
  }),
);

router.post(
  '/',
  validateBody(recordPaymentSchema),
  asyncHandler(async (req, res) => {
    const result = await paymentService.recordPayment(
      {
        memberId: req.body.memberId,
        scheduleId: req.body.scheduleId ?? undefined,
        occurrenceId: req.body.occurrenceId ?? undefined,
        amountMinor: req.body.amountMinor,
        paymentDate: req.body.paymentDate,
        method: req.body.method,
        methodCustom: req.body.methodCustom ?? undefined,
        transactionReference: req.body.transactionReference ?? undefined,
        allocationMode: req.body.allocationMode,
        occurrenceIds: req.body.occurrenceIds,
        receiptNumber: req.body.receiptNumber ?? undefined,
        idempotencyKey: req.body.idempotencyKey ?? undefined,
        notes: req.body.notes ?? undefined,
      },
      { ...ctx(req), autoSms: req.body.sendConfirmationSms },
    );
    ok(res, result, 201);
  }),
);

router.post(
  '/apply-credit',
  validateBody(applyCreditSchema),
  asyncHandler(async (req, res) => {
    const result = await paymentService.applyMemberCredit(
      {
        memberId: req.body.memberId,
        amountMinor: req.body.amountMinor,
      },
      ctx(req),
    );
    ok(res, result);
  }),
);

router.post(
  '/:id/reverse',
  validateBody(reversePaymentSchema),
  asyncHandler(async (req, res) => {
    const result = await paymentService.reversePayment(req.params.id, { reason: req.body.reason }, ctx(req));
    ok(res, result);
  }),
);

export default router;
