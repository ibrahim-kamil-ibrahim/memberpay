import type { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from '../lib/tokens';
import { errors } from '../lib/errors';
import { adminCache } from '../lib/adminCache';

/**
 * Verifies the Bearer access token, checks the admin still exists, is active
 * and that the token version matches (password change / logout-all bumps the
 * version and instantly invalidates every outstanding session).
 *
 * The admin row comes from a 15s cache (see lib/adminCache) - one SELECT
 * per request is replaced by one per TTL, and every tokenVersion/isActive
 * write path invalidates it so revocation stays instant.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) throw errors.unauthorized('Missing access token');
    const token = header.slice(7).trim();
    const payload = verifyAccessToken(token);

    const admin = await adminCache.get(payload.sub);
    if (!admin) throw errors.unauthorized('Account no longer exists');
    if (!admin.isActive) throw errors.forbidden('Account is disabled');
    if (admin.tokenVersion !== payload.tv) throw errors.unauthorized('Session was revoked, please sign in again');

    req.adminId = admin.id;
    req.adminUsername = admin.username;
    req.tokenVersion = admin.tokenVersion;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdminUsername(req: Request): string {
  if (!req.adminId) throw errors.unauthorized();
  return req.adminId;
}
