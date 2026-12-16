import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { authLimiter, recoveryLimiter } from '../middleware/rateLimit';
import { passwordPolicy, uuid } from '../middleware/schemas';
import { requireAuth } from '../middleware/auth';
import * as authService from '../services/authService';
import { prisma } from '../db/prisma';

const router = Router();

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

const refreshSchema = z.object({ refreshToken: z.string().min(20).max(500) });

const setupSchema = z.object({
  setupToken: z.string().min(1),
  username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/),
  password: passwordPolicy,
  fullName: z.string().min(2).max(120),
  email: z.string().email().optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordPolicy,
});

const recoveryRequestSchema = z.object({
  username: z.string().min(1),
  setupToken: z.string().min(1),
});

const recoveryResetSchema = z.object({
  recoveryToken: z.string().min(20),
  newPassword: passwordPolicy,
});

const ctx = (req: Parameters<typeof requireAuth>[0]) => ({
  adminId: req.adminId ?? '',
  ip: req.clientIp,
  userAgent: req.headers['user-agent'],
});

router.post(
  '/setup',
  authLimiter,
  validateBody(setupSchema),
  asyncHandler(async (req, res) => {
    const admin = await authService.setupAdmin(req.body);
    ok(res, admin, 201);
  }),
);

router.post(
  '/login',
  authLimiter,
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.login(req.body.username, req.body.password, {
      ip: req.clientIp,
      userAgent: req.headers['user-agent'],
    });
    ok(res, result);
  }),
);

router.post(
  '/refresh',
  authLimiter,
  validateBody(refreshSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.refresh(req.body.refreshToken, {
      ip: req.clientIp,
      userAgent: req.headers['user-agent'],
    });
    ok(res, result);
  }),
);

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const body = refreshSchema.partial().parse(req.body ?? {});
    await authService.logout(body.refreshToken, { adminId: req.adminId, ip: req.clientIp });
    ok(res, { loggedOut: true });
  }),
);

router.post(
  '/logout-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    await authService.logoutAll(ctx(req));
    ok(res, { loggedOut: true, allSessionsRevoked: true });
  }),
);

router.post(
  '/change-password',
  requireAuth,
  validateBody(changePasswordSchema),
  asyncHandler(async (req, res) => {
    await authService.changePassword(ctx(req), req.body.currentPassword, req.body.newPassword);
    ok(res, { changed: true, sessionsRevoked: true });
  }),
);

router.post(
  '/request-recovery',
  authLimiter,
  recoveryLimiter,
  validateBody(recoveryRequestSchema),
  asyncHandler(async (req, res) => {
    const result = await authService.requestRecovery(req.body.username, req.body.setupToken, req.clientIp);
    ok(res, result);
  }),
);

router.post(
  '/reset-password',
  authLimiter,
  recoveryLimiter,
  validateBody(recoveryResetSchema),
  asyncHandler(async (req, res) => {
    await authService.resetPassword(req.body.recoveryToken, req.body.newPassword, req.clientIp);
    ok(res, { reset: true });
  }),
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const admin = await authService.getProfile(req.adminId!);
    const sessions = await authService.getActiveSessionCount(req.adminId!);
    ok(res, { ...admin, activeSessions: sessions });
  }),
);

router.get(
  '/setup-status',
  asyncHandler(async (_req, res) => {
    const count = await prisma.admin.count();
    ok(res, { initialised: count > 0 });
  }),
);

export default router;
