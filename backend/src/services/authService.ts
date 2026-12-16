import { randomUUID, timingSafeEqual } from 'node:crypto';
import { prisma, withTransaction, Tx } from '../db/prisma';
import { env } from '../config/env';
import { errors } from '../lib/errors';
import { invalidateAdminCache } from '../lib/adminCache';
import { checkPasswordPolicy, hashPassword, randomToken, sha256, verifyPassword } from '../lib/password';
import { signAccessToken } from '../lib/tokens';
import { recordAudit } from './auditService';
import jwt from 'jsonwebtoken';

const MAX_ATTEMPTS = env.MAX_LOGIN_ATTEMPTS;
const LOCK_MINUTES = env.LOGIN_LOCK_MINUTES;
const REFRESH_TTL_MS = parseTtlMs(env.JWT_REFRESH_TTL, 30 * 24 * 60 * 60 * 1000);
const RECOVERY_TTL_MS = 15 * 60 * 1000;

function parseTtlMs(ttl: string, fallback: number): number {
  const m = /^(\d+)([smhd])$/.exec(ttl.trim());
  if (!m) return fallback;
  const n = Number(m[1]);
  const unit = m[2] === 's' ? 1000 : m[2] === 'm' ? 60_000 : m[2] === 'h' ? 3_600_000 : 86_400_000;
  return n * unit;
}

/** Constant-time comparison so responses cannot reveal how much of the
 *  deployment SETUP_TOKEN was correct (length mismatch is not secret here). */
function setupTokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface AuthContext {
  adminId?: string;
  ip?: string;
  userAgent?: string;
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  admin: PublicAdmin;
}

export interface PublicAdmin {
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

function toPublicAdmin(admin: {
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}): PublicAdmin {
  return {
    id: admin.id,
    username: admin.username,
    fullName: admin.fullName,
    email: admin.email,
    mustChangePassword: admin.mustChangePassword,
    lastLoginAt: admin.lastLoginAt?.toISOString() ?? null,
    createdAt: admin.createdAt.toISOString(),
  };
}

async function issueTokens(admin: { id: string; username: string; tokenVersion: number }, ctx: AuthContext): Promise<{
  accessToken: string;
  refreshToken: string;
}> {
  const accessToken = signAccessToken({ sub: admin.id, tv: admin.tokenVersion, uname: admin.username });
  const rawRefresh = randomToken(64);
  await prisma.refreshToken.create({
    data: {
      adminId: admin.id,
      tokenHash: sha256(rawRefresh),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      deviceInfo: ctx.userAgent ?? null,
      ip: ctx.ip ?? null,
    },
  });
  return { accessToken, refreshToken: rawRefresh };
}

/** POST /api/v1/auth/login */
export async function login(
  username: string,
  password: string,
  ctx: AuthContext,
): Promise<LoginResult> {
  const admin = await prisma.admin.findFirst({
    where: { OR: [{ username: username.toLowerCase() }, { username }] },
  });

  if (!admin) {
    // Constant-ish work to avoid trivial timing difference on unknown users.
    await hashPassword('timing-equaliser');
    await recordAudit({
      action: 'AUTH_LOGIN_FAILED',
      entityType: 'admin',
      metadata: { username, reason: 'unknown_user' },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    throw errors.invalidCredentials();
  }

  if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) {
    const minutes = Math.ceil((admin.lockedUntil.getTime() - Date.now()) / 60_000);
    await recordAudit({
      adminId: admin.id,
      action: 'AUTH_LOGIN_LOCKED',
      entityType: 'admin',
      entityId: admin.id,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    throw errors.locked(`Account locked after repeated failed attempts. Try again in ${minutes} minute(s).`);
  }

  if (!admin.isActive) throw errors.forbidden('Account is disabled');

  const valid = await verifyPassword(password, admin.passwordHash);
  if (!valid) {
    const failed = admin.failedLoginCount + 1;
    const shouldLock = failed >= MAX_ATTEMPTS;
    await prisma.admin.update({
      where: { id: admin.id },
      data: {
        failedLoginCount: failed,
        lockedUntil: shouldLock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : admin.lockedUntil,
      },
    });
    await recordAudit({
      adminId: admin.id,
      action: 'AUTH_LOGIN_FAILED',
      entityType: 'admin',
      entityId: admin.id,
      metadata: { failedAttempts: failed, locked: shouldLock },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    if (shouldLock) {
      throw errors.locked(`Account locked for ${LOCK_MINUTES} minutes after ${failed} failed attempts.`);
    }
    throw errors.invalidCredentials(`Incorrect password (${MAX_ATTEMPTS - failed} attempt(s) remaining)`);
  }

  const updated = await prisma.admin.update({
    where: { id: admin.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
  });

  const tokens = await issueTokens(updated, ctx);
  await recordAudit({
    adminId: admin.id,
    action: 'AUTH_LOGIN',
    entityType: 'admin',
    entityId: admin.id,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { ...tokens, expiresIn: env.JWT_ACCESS_TTL, admin: toPublicAdmin(updated) };
}

/** POST /api/v1/auth/refresh — rotates the refresh token on every use. */
export async function refresh(rawToken: string, ctx: AuthContext): Promise<LoginResult> {
  const tokenHash = sha256(rawToken);
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash }, include: { admin: true } });

  if (!stored || stored.revokedAt) throw errors.unauthorized('Invalid refresh token');
  if (stored.expiresAt.getTime() < Date.now()) throw errors.unauthorized('Refresh token expired');
  if (!stored.admin.isActive) throw errors.forbidden('Account is disabled');

  const admin = stored.admin;
  const tokens = await withTransaction(async (tx) => {
    await tx.refreshToken.update({ where: { id: stored.id }, data: { revokedAt: new Date() } });
    const accessToken = signAccessToken({ sub: admin.id, tv: admin.tokenVersion, uname: admin.username });
    const raw = randomToken(64);
    await tx.refreshToken.create({
      data: {
        adminId: admin.id,
        tokenHash: sha256(raw),
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        deviceInfo: ctx.userAgent ?? null,
        ip: ctx.ip ?? null,
      },
    });
    return { accessToken, refreshToken: raw };
  });

  return { ...tokens, expiresIn: env.JWT_ACCESS_TTL, admin: toPublicAdmin(admin) };
}

/** POST /api/v1/auth/logout — revokes the presented refresh token. */
export async function logout(rawToken: string | undefined, ctx: AuthContext): Promise<void> {
  if (rawToken) {
    await prisma.refreshToken.updateMany({
      where: { tokenHash: sha256(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  if (ctx.adminId) {
    await recordAudit({
      adminId: ctx.adminId,
      action: 'AUTH_LOGOUT',
      entityType: 'admin',
      entityId: ctx.adminId,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  }
}

/** POST /api/v1/auth/logout-all — revokes every session (tokenVersion bump). */
export async function logoutAll(ctx: AuthContext): Promise<void> {
  if (!ctx.adminId) throw errors.unauthorized();
  await withTransaction(async (tx) => {
    await tx.admin.update({ where: { id: ctx.adminId }, data: { tokenVersion: { increment: 1 } } });
    await tx.refreshToken.updateMany({
      where: { adminId: ctx.adminId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
  invalidateAdminCache(ctx.adminId);
  await recordAudit({ adminId: ctx.adminId, action: 'AUTH_LOGOUT_ALL', entityType: 'admin', entityId: ctx.adminId, ip: ctx.ip });
}

/** POST /api/v1/auth/change-password */
export async function changePassword(
  ctx: AuthContext,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (!ctx.adminId) throw errors.unauthorized();
  const admin = await prisma.admin.findUniqueOrThrow({ where: { id: ctx.adminId } });
  const valid = await verifyPassword(currentPassword, admin.passwordHash);
  if (!valid) {
    await recordAudit({ adminId: admin.id, action: 'AUTH_PASSWORD_CHANGE_FAILED', entityType: 'admin', entityId: admin.id, ip: ctx.ip });
    throw errors.invalidCredentials('Current password is incorrect');
  }
  const policy = checkPasswordPolicy(newPassword);
  if (!policy.ok) throw errors.validation('New password does not meet the policy', policy.errors);
  if (await verifyPassword(newPassword, admin.passwordHash)) {
    throw errors.validation('New password must be different from the current password');
  }

  const hash = await hashPassword(newPassword);
  await withTransaction(async (tx) => {
    await tx.admin.update({
      where: { id: admin.id },
      data: { passwordHash: hash, mustChangePassword: false, tokenVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({ where: { adminId: admin.id, revokedAt: null }, data: { revokedAt: new Date() } });
  });
  invalidateAdminCache(admin.id);
  await recordAudit({ adminId: admin.id, action: 'AUTH_PASSWORD_CHANGED', entityType: 'admin', entityId: admin.id, ip: ctx.ip });
}

interface RecoveryPayload {
  sub: string;
  type: 'recovery';
}

/**
 * Password recovery for a single-admin deployment.
 * There is no mail server: possession of the deployment SETUP_TOKEN proves
 * control of the installation and unlocks a short-lived recovery token.
 */
export async function requestRecovery(
  username: string,
  setupToken: string,
  ip?: string,
): Promise<{ recoveryToken: string }> {
  if (!env.SETUP_TOKEN || !setupTokenMatches(setupToken, env.SETUP_TOKEN)) {
    throw errors.forbidden('Invalid deployment setup token');
  }
  const admin = await prisma.admin.findFirst({ where: { username: username.toLowerCase() } });
  if (!admin) throw errors.notFound('Administrator account not found');
  const recoveryToken = jwt.sign(
    { sub: admin.id, type: 'recovery', jti: randomUUID() },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m', issuer: 'membapay', audience: 'membapay-admin' },
  );
  // jti keeps the hash unique even for two requests in the same second;
  // only the hash is stored, never the raw token.
  await prisma.recoveryToken.create({
    data: {
      tokenHash: sha256(recoveryToken),
      adminId: admin.id,
      expiresAt: new Date(Date.now() + RECOVERY_TTL_MS),
      requestIp: ip ?? null,
    },
  });
  await recordAudit({ adminId: admin.id, action: 'AUTH_RECOVERY_REQUESTED', entityType: 'admin', entityId: admin.id, ip });
  return { recoveryToken };
}

export async function resetPassword(
  recoveryToken: string,
  newPassword: string,
  ip?: string,
): Promise<void> {
  let payload: RecoveryPayload;
  try {
    payload = jwt.verify(recoveryToken, env.JWT_ACCESS_SECRET, {
      issuer: 'membapay',
      audience: 'membapay-admin',
    }) as RecoveryPayload;
  } catch {
    throw errors.unauthorized('Recovery token is invalid or expired');
  }
  if (payload.type !== 'recovery') throw errors.unauthorized('Recovery token is invalid or expired');

  const policy = checkPasswordPolicy(newPassword);
  if (!policy.ok) throw errors.validation('Password does not meet the policy', policy.errors);

  const hash = await hashPassword(newPassword);
  const now = new Date();
  const tokenHash = sha256(recoveryToken);

  await withTransaction(async (tx) => {
    const stored = await tx.recoveryToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.usedAt || stored.expiresAt <= now || stored.adminId !== payload.sub) {
      throw errors.unauthorized('Recovery token is invalid or expired');
    }
    // One-time use: consume this token and invalidate every other outstanding
    // recovery token for the admin in the SAME transaction as the password change.
    await tx.recoveryToken.updateMany({ where: { adminId: payload.sub }, data: { usedAt: now } });
    await tx.admin.update({
      where: { id: payload.sub },
      data: { passwordHash: hash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, tokenVersion: { increment: 1 } },
    });
    // Revoke ALL sessions for the admin.
    await tx.refreshToken.updateMany({ where: { adminId: payload.sub, revokedAt: null }, data: { revokedAt: now } });
  });
  invalidateAdminCache(payload.sub);
  await recordAudit({ adminId: payload.sub, action: 'AUTH_PASSWORD_RESET', entityType: 'admin', entityId: payload.sub, ip });
}

/**
 * One-time deployment bootstrap. The database trigger guarantees that a
 * second administrator can never be created, whatever this endpoint does.
 */
export async function setupAdmin(input: {
  setupToken: string | undefined;
  username: string;
  password: string;
  fullName: string;
  email?: string;
}): Promise<PublicAdmin> {
  if (!env.SETUP_TOKEN || !setupTokenMatches(input.setupToken ?? '', env.SETUP_TOKEN)) {
    throw errors.forbidden('Invalid deployment setup token');
  }
  const existing = await prisma.admin.count();
  if (existing > 0) throw errors.conflict('Administrator already exists. Use password recovery instead.');

  const policy = checkPasswordPolicy(input.password);
  if (!policy.ok) throw errors.validation('Password does not meet the policy', policy.errors);

  const hash = await hashPassword(input.password);
  let admin;
  try {
    admin = await prisma.admin.create({
      data: {
        username: input.username.toLowerCase(),
        fullName: input.fullName,
        email: input.email ?? null,
        passwordHash: hash,
        mustChangePassword: false,
        isActive: true,
      },
    });
  } catch (err) {
    // unique index on (true) — the single-admin guard fired
    if ((err as { code?: string }).code === 'P2002') throw errors.conflict('Administrator already exists');
    throw err;
  }
  await recordAudit({ adminId: admin.id, action: 'AUTH_ADMIN_BOOTSTRAPPED', entityType: 'admin', entityId: admin.id });
  return toPublicAdmin(admin);
}

export async function getProfile(adminId: string): Promise<PublicAdmin> {
  const admin = await prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
  return toPublicAdmin(admin);
}

export async function getActiveSessionCount(adminId: string, tx?: Tx): Promise<number> {
  const client = tx ?? prisma;
  return client.refreshToken.count({
    where: { adminId, revokedAt: null, expiresAt: { gt: new Date() } },
  });
}
