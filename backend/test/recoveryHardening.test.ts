import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/db/prisma';
import { env } from '../src/config/env';
import { sha256 } from '../src/lib/password';
import * as authService from '../src/services/authService';

const ADMIN_ID = '40a0375a-5166-42e8-85d3-baf2071a7850';
const IP = '1.2.3.4';
const SETUP = 'correct-setup-token';
const GENERIC = 'Invalid deployment setup token';
const TOKEN_ERROR = 'Recovery token is invalid or expired';

interface RecoveryRow {
  tokenHash: string;
  adminId: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
  requestIp: string | null;
}

let rows: RecoveryRow[];
let auditCalls: Array<Record<string, any>>;
let adminUpdates: unknown[];
let refreshRevokes: unknown[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
  rows = [];
  auditCalls = [];
  adminUpdates = [];
  refreshRevokes = [];
  env.SETUP_TOKEN = SETUP;

  vi.spyOn(prisma, '$transaction').mockImplementation(
    (async (fn: (c: typeof prisma) => Promise<unknown>) => fn(prisma)) as never,
  );
  vi.spyOn(prisma.admin, 'findFirst').mockResolvedValue({ id: ADMIN_ID, username: 'admin' } as never);
  vi.spyOn(prisma.recoveryToken, 'create').mockImplementation(
    (async (args: { data: RecoveryRow }) => {
      const row = { ...args.data };
      rows.push(row);
      return row;
    }) as never,
  );
  vi.spyOn(prisma.recoveryToken, 'findUnique').mockImplementation(
    (async (args: { where: { tokenHash: string } }) =>
      rows.find((r) => r.tokenHash === args.where.tokenHash) ?? null) as never,
  );
  vi.spyOn(prisma.recoveryToken, 'updateMany').mockImplementation(
    (async (args: { where: { adminId: string }; data: { usedAt: Date } }) => {
      for (const r of rows) {
        if (r.adminId === args.where.adminId) r.usedAt = args.data.usedAt;
      }
      return { count: rows.length };
    }) as never,
  );
  vi.spyOn(prisma.admin, 'update').mockImplementation(
    (async (args: unknown) => {
      adminUpdates.push(args);
      return args;
    }) as never,
  );
  vi.spyOn(prisma.refreshToken, 'updateMany').mockImplementation(
    (async (args: unknown) => {
      refreshRevokes.push(args);
      return { count: 1 };
    }) as never,
  );
  vi.spyOn(prisma.auditLog, 'create').mockImplementation(
    (async (args: Record<string, any>) => {
      auditCalls.push(args);
      return args.data;
    }) as never,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  env.SETUP_TOKEN = undefined;
});

describe('Phase 2 — one-time-use password recovery', () => {
  it('rejects wrong SETUP_TOKEN with the same generic error (no almost-correct hint)', async () => {
    const wrongShort = await authService.requestRecovery('admin', SETUP.slice(0, -1)).catch((e) => e);
    const wrongSameLength = await authService.requestRecovery('admin', SETUP.slice(0, -1) + 'x').catch((e) => e);
    const missing = await authService.requestRecovery('admin', '').catch((e) => e);
    for (const err of [wrongShort, wrongSameLength, missing]) {
      expect(err).toMatchObject({ code: 'FORBIDDEN', message: GENERIC });
    }
  });

  it('stores only the token hash with a 15m expiry and request IP', async () => {
    const { recoveryToken } = await authService.requestRecovery('admin', SETUP, IP);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.tokenHash).toBe(sha256(recoveryToken));
    expect(row.adminId).toBe(ADMIN_ID);
    expect(row.requestIp).toBe(IP);
    expect(row.usedAt ?? null).toBeNull();
    expect(row.expiresAt.getTime()).toBe(Date.now() + 15 * 60 * 1000);
    expect(JSON.stringify(row)).not.toContain(recoveryToken);

    const requested = auditCalls.find((c) => c.data.action === 'AUTH_RECOVERY_REQUESTED');
    expect(requested?.data.ip).toBe(IP);
    expect(JSON.stringify(requested)).not.toContain(recoveryToken);
  });

  it('resets password, consumes the token, invalidates other recovery tokens and revokes all refresh tokens', async () => {
    const first = await authService.requestRecovery('admin', SETUP, IP);
    const second = await authService.requestRecovery('admin', SETUP, IP);
    expect(rows).toHaveLength(2);

    await authService.resetPassword(first.recoveryToken, 'NewPass12', IP);

    expect(rows.every((r) => r.usedAt !== null)).toBe(true);
    expect(adminUpdates).toHaveLength(1);
    expect(refreshRevokes).toEqual([
      { where: { adminId: ADMIN_ID, revokedAt: null }, data: { revokedAt: expect.any(Date) } },
    ]);
    const reset = auditCalls.find((c) => c.data.action === 'AUTH_PASSWORD_RESET');
    expect(reset?.data.ip).toBe(IP);
    expect(JSON.stringify(reset)).not.toContain(first.recoveryToken);
    expect(JSON.stringify(reset)).not.toContain(second.recoveryToken);
  });

  it('rejects reuse of a consumed recovery token', async () => {
    const { recoveryToken } = await authService.requestRecovery('admin', SETUP, IP);
    await authService.resetPassword(recoveryToken, 'NewPass12', IP);
    await expect(authService.resetPassword(recoveryToken, 'NewPass34', IP)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: TOKEN_ERROR,
    });
  });

  it('rejects an expired recovery token', async () => {
    const { recoveryToken } = await authService.requestRecovery('admin', SETUP, IP);
    rows[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(authService.resetPassword(recoveryToken, 'NewPass12', IP)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: TOKEN_ERROR,
    });
  });

  it('rejects a signed recovery token with no stored row', async () => {
    const { recoveryToken } = await authService.requestRecovery('admin', SETUP, IP);
    rows = [];
    await expect(authService.resetPassword(recoveryToken, 'NewPass12', IP)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: TOKEN_ERROR,
    });
  });
});
