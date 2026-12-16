import http from 'node:http';
import { Duplex } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { adminCache } from '../src/lib/adminCache';
import { signAccessToken } from '../src/lib/tokens';
import { prisma } from '../src/db/prisma';
import { env } from '../src/config/env';
import { scrubSensitive } from '../src/lib/redact';
import { captureException } from '../src/lib/errorTracking';
import { encryptBackup, decryptBackup, pruneBackups } from '../src/scripts/backup';
import { parseArgs, validateRestoreArgs, buildTargetUrl } from '../src/scripts/restore';
import { resetProviderHealth } from '../src/sms/providerHealth';
import * as smsService from '../src/services/smsService';

const app = createApp();

type InvokeTarget = (req: unknown, res: unknown, cb: (err?: unknown) => void) => void;

function invokeApp(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  targetApp: InvokeTarget = app,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
    const socket = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } });
    Object.assign(socket, { remoteAddress: '127.0.0.1' });
    const req = new http.IncomingMessage(socket as never);
    req.method = method;
    req.url = url;
    req.headers = {
      host: 'localhost:4000',
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
      ...headers,
    };
    const res = new http.ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return origWrite(chunk as never, ...(rest as [never]));
    }) as typeof res.write;
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        parsed = raw ? JSON.parse(raw) : {};
      } catch {
        parsed = { raw };
      }
      resolve({ status: res.statusCode, body: parsed });
      return origEnd(chunk as never, ...(rest as [never]));
    }) as typeof res.end;
    targetApp(req, res, (err?: unknown) => {
      if (err) reject(err);
    });
    if (payload) req.push(payload);
    req.push(null);
  });
}

const adminHeaders = () => ({
  authorization: `Bearer ${signAccessToken({ sub: 'admin-1', tv: 0, uname: 'admin' })}`,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 3 — GET /admin/dead-letter-jobs', () => {
  beforeEach(() => {
    vi.spyOn(adminCache, 'get').mockResolvedValue({
      id: 'admin-1', username: 'admin', isActive: true, tokenVersion: 0,
    });
  });

  it('requires authentication (401)', async () => {
    const res = await invokeApp('GET', '/api/v1/admin/dead-letter-jobs');
    expect(res.status).toBe(401);
  });

  it('returns count + last failed jobs with scrubbed errors and no payload', async () => {
    vi.spyOn(prisma.notificationJob, 'count').mockResolvedValue(2);
    vi.spyOn(prisma.notificationJob, 'findMany').mockResolvedValue([
      {
        id: 'job-1', type: 'SEND_SMS', attempts: 5, maxAttempts: 5,
        lastError: 'failed for token=abc123 phone 251911223344',
        relatedType: 'SMS_LOG', relatedId: 'log-1',
        createdAt: new Date(), updatedAt: new Date(),
        payload: { secret: 'should-not-appear' },
      },
    ] as never);

    const res = await invokeApp('GET', '/api/v1/admin/dead-letter-jobs', undefined, adminHeaders());
    expect(res.status).toBe(200);
    const data = res.body.data as Record<string, unknown>;
    expect(data.count).toBe(2);
    const items = data.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]!.payload).toBeUndefined();
    expect(items[0]!.lastError).not.toContain('abc123');
    expect(items[0]!.lastError).not.toContain('251911223344');
  });
});

describe('Phase 3 — failedJobs in SMS stats and healthz provider summary', () => {
  it('getSmsStats includes failedJobs', async () => {
    resetProviderHealth();
    vi.spyOn(prisma.smsLog, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.smsLog, 'groupBy').mockResolvedValue([] as never);
    vi.spyOn(prisma.smsLog, 'findMany').mockResolvedValue([] as never);
    vi.spyOn(prisma.notificationJob, 'count').mockResolvedValue(7);
    vi.spyOn(prisma.setting, 'findUnique').mockResolvedValue(null);
    const stats = await smsService.getSmsStats();
    expect(stats.failedJobs).toBe(7);
  });

  it('healthz adds a secret-free provider summary', async () => {
    resetProviderHealth();
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([] as never);
    vi.spyOn(prisma.smsLog, 'findMany').mockResolvedValue([] as never);
    const res = await invokeApp('GET', '/api/v1/healthz');
    expect(res.status).toBe(200);
    const data = res.body.data as Record<string, unknown>;
    const provider = data.smsProvider as Record<string, unknown>;
    expect(provider.consecutiveFailures).toBe(0);
    expect(provider.threshold).toBeGreaterThan(0);
    expect(provider).not.toHaveProperty('lastError');
  });
});

describe('Phase 3 — redaction', () => {
  it('masks bearer tokens, token= values and phone numbers', () => {
    const s = scrubSensitive('Authorization: Bearer abc.def-123 | token=xyz789 | phone 251911223344');
    expect(s).not.toContain('abc.def-123');
    expect(s).not.toContain('xyz789');
    expect(s).not.toContain('251911223344');
    expect(s).toContain('[MASKED]');
    expect(s).toContain('[PHONE]');
  });
});

describe('Phase 3 — opt-in error tracking', () => {
  afterEach(() => {
    env.SENTRY_DSN = undefined;
    vi.unstubAllGlobals();
  });

  it('does nothing when SENTRY_DSN is not configured', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    env.SENTRY_DSN = undefined;
    captureException(new Error('boom'), { authorization: 'Bearer secret' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Phase 3 — backup encryption/retention and restore safety gate', () => {
  it('encrypts and decrypts a backup round-trip', () => {
    const original = Buffer.from('CREATE TABLE t (id int); -- 251911223344');
    const encrypted = encryptBackup(original, 'passphrase-123');
    expect(Buffer.compare(encrypted, original)).not.toBe(0);
    expect(encrypted.length).toBeGreaterThan(original.length);
    expect(decryptBackup(encrypted, 'passphrase-123')).toEqual(original);
  });

  it('pruneBackups keeps only the newest N backups', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'membapay-bk-'));
    try {
      for (let i = 0; i < 16; i++) {
        const name = `membapay-2026-12-16T10-00-0${String(i).padStart(2, '0')}Z.sql.gz`;
        fs.writeFileSync(path.join(dir, name), 'x');
      }
      const removed = pruneBackups(3, dir);
      expect(removed).toHaveLength(13);
      expect(fs.readdirSync(dir)).toHaveLength(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('restore refuses without --db and --confirm, and uses the explicit DB name', () => {
    expect(validateRestoreArgs(parseArgs(['--file', 'backup.sql.gz']))).toContain('--db');
    expect(validateRestoreArgs(parseArgs(['--db', 'scratch', '--file', 'backup.sql.gz']))).toContain('--confirm');
    const args = parseArgs(['--db', 'scratch', '--confirm', '--file', 'backup.sql.gz']);
    expect(validateRestoreArgs(args)).toContain('backup file not found');
    expect(new URL(buildTargetUrl('scratch')).pathname).toBe('/scratch');
  });
});
