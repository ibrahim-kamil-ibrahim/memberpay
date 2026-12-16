import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import * as authService from '../services/authService';
import { prisma } from '../db/prisma';
import { recordAudit } from '../services/auditService';
import { scrubSensitive } from '../lib/redact';

const router = Router();
router.use(requireAuth);

const updateProfileSchema = z.object({
  fullName: z.string().min(2).max(120).optional(),
  email: z.string().email().optional().nullable(),
});

router.get(
  '/profile',
  asyncHandler(async (req: Request, res) => {
    const profile = await authService.getProfile(req.adminId!);
    const activeSessions = await authService.getActiveSessionCount(req.adminId!);
    ok(res, { ...profile, activeSessions });
  }),
);

router.put(
  '/profile',
  validateBody(updateProfileSchema),
  asyncHandler(async (req: Request, res) => {
    const data: { fullName?: string; email?: string | null } = {};
    if (req.body.fullName !== undefined) data.fullName = req.body.fullName.trim();
    if (req.body.email !== undefined) data.email = req.body.email;

    await prisma.admin.update({
      where: { id: req.adminId! },
      data,
    });
    await recordAudit({
      adminId: req.adminId!,
      action: 'ADMIN_PROFILE_UPDATED',
      entityType: 'admin',
      entityId: req.adminId!,
      after: data,
      ip: req.clientIp,
    });
    const profile = await authService.getProfile(req.adminId!);
    ok(res, profile);
  }),
);

router.get(
  '/dead-letter-jobs',
  asyncHandler(async (_req: Request, res) => {
    const [count, rows] = await Promise.all([
      prisma.notificationJob.count({ where: { status: 'FAILED' } }),
      prisma.notificationJob.findMany({
        where: { status: 'FAILED' },
        orderBy: { updatedAt: 'desc' },
        take: 50,
        // payload is deliberately excluded: job payloads can contain phone
        // numbers or other sensitive data.
        select: {
          id: true,
          type: true,
          attempts: true,
          maxAttempts: true,
          lastError: true,
          relatedType: true,
          relatedId: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);
    ok(res, {
      count,
      items: rows.map((row) => ({
        id: row.id,
        type: row.type,
        attempts: row.attempts,
        maxAttempts: row.maxAttempts,
        lastError: row.lastError ? scrubSensitive(row.lastError) : null,
        relatedType: row.relatedType,
        relatedId: row.relatedId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
    });
  }),
);

router.get(
  '/audit-logs',
  asyncHandler(async (req: Request, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));
    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.auditLog.count(),
    ]);
    ok(res, { items, total, page, pageSize });
  }),
);

export default router;

