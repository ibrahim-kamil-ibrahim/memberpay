import { prisma } from '../db/prisma';
import { toJson } from '../lib/serialize';
import type { Prisma } from '@prisma/client';

export interface AuditEntry {
  adminId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Append-only audit trail. Writing an audit entry must never break the
 * business operation, so failures are logged instead of thrown.
 */
export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    const data: Prisma.AuditLogCreateInput = {
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      ip: entry.ip ?? null,
      userAgent: entry.userAgent ?? null,
    };
    if (entry.adminId) data.admin = { connect: { id: entry.adminId } };
    if (entry.before !== undefined) data.before = toJson(entry.before) as Prisma.InputJsonValue;
    if (entry.after !== undefined) data.after = toJson(entry.after) as Prisma.InputJsonValue;
    if (entry.metadata !== undefined) data.metadata = toJson(entry.metadata) as Prisma.InputJsonValue;
    await prisma.auditLog.create({ data });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('audit log write failed', err);
  }
}
