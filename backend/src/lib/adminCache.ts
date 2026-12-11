import { prisma } from '../db/prisma';

/**
 * Short-TTL cache of the admin row that requireAuth needs on every request
 * (id, username, isActive, tokenVersion). Without it each authenticated
 * request pays one extra SELECT against a sleeping/cold database.
 *
 * Correctness rules:
 * - never negatively caches (a missing admin is re-checked every time)
 * - every write path that bumps tokenVersion or disables the account MUST
 *   call invalidateAdminCache(adminId) so revocation stays instant
 * - entries older than ADMIN_CACHE_TTL_MS are dropped on read
 */

export interface AdminRow {
  id: string;
  username: string;
  isActive: boolean;
  tokenVersion: number;
}

export type AdminLoader = (id: string) => Promise<AdminRow | null>;

export const ADMIN_CACHE_TTL_MS = 15_000;

export interface AdminCache {
  get(id: string): Promise<AdminRow | null>;
  invalidate(id?: string): void;
}

export function createAdminCache(load: AdminLoader, ttlMs = ADMIN_CACHE_TTL_MS): AdminCache {
  const entries = new Map<string, { row: AdminRow; expires: number }>();
  return {
    async get(id: string): Promise<AdminRow | null> {
      const now = Date.now();
      const hit = entries.get(id);
      if (hit && hit.expires > now) return { ...hit.row };
      const row = await load(id);
      if (row) {
        entries.set(id, { row, expires: now + ttlMs });
        return { ...row };
      }
      entries.delete(id);
      return null;
    },
    invalidate(id?: string): void {
      if (id) entries.delete(id);
      else entries.clear();
    },
  };
}

/** Shared instance backed by the real database. */
export const adminCache: AdminCache = createAdminCache((id) =>
  prisma.admin.findUnique({
    where: { id },
    select: { id: true, username: true, isActive: true, tokenVersion: true },
  }),
);

export function invalidateAdminCache(id?: string): void {
  adminCache.invalidate(id);
}
