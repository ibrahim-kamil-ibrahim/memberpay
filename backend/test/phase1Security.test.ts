import http from 'node:http';
import { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Request, Response } from 'express';
import type { RateLimitRequestHandler } from 'express-rate-limit';
import { createApp } from '../src/app';
import { adminCache } from '../src/lib/adminCache';
import { signAccessToken } from '../src/lib/tokens';
import { env } from '../src/config/env';
import { smsLimiter, exportLimiter, recoveryLimiter, penaltyScanLimiter } from '../src/middleware/rateLimit';
import { GeezSmsAdapter } from '../src/sms/geezSmsAdapter';

// Activate rate limiters during tests (default: skipped in test env).
process.env.ENABLE_RATE_LIMIT_TESTS = 'true';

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
    const socket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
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

/**
 * Builds a tiny express app with a single POST /limited route guarded by the
 * given limiter. trust proxy is enabled so req.ip is taken from the
 * x-forwarded-for header passed with each request.
 */
function createLimitedApp(limiter: RateLimitRequestHandler) {
  const limitedApp = express();
  limitedApp.set('trust proxy', 1);
  limitedApp.post('/limited', limiter, (_req: Request, res: Response) => {
    res.json({ ok: true });
  });
  return limitedApp;
}

async function expectLimitedThenBlocked(
  limiter: RateLimitRequestHandler,
  max: number,
): Promise<void> {
  const limitedApp = createLimitedApp(limiter);
  for (let i = 0; i < max; i++) {
    const res = await invokeApp(
      'POST',
      '/limited',
      undefined,
      { 'x-forwarded-for': '203.0.113.9' },
      limitedApp,
    );
    expect(res.status).toBe(200);
    expect((res.body as Record<string, unknown>).ok).toBe(true);
  }
  const blocked = await invokeApp(
    'POST',
    '/limited',
    undefined,
    { 'x-forwarded-for': '203.0.113.9' },
    limitedApp,
  );
  expect(blocked.status).toBe(429);
  expect((blocked.body as Record<string, unknown>).error).toMatchObject({ code: 'RATE_LIMITED' });
}

describe('Phase 1A — debug endpoint is admin-gated', () => {
  beforeEach(() => {
    vi.spyOn(adminCache, 'get').mockResolvedValue({
      id: 'admin-1',
      username: 'admin',
      isActive: true,
      tokenVersion: 0,
    });
  });

  it('returns 401 for unauthenticated requests', async () => {
    const res = await invokeApp('GET', '/api/v1/debug/outbound-ip');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('returns 200 for authenticated requests (fetch stubbed)', async () => {
    const token = signAccessToken({ sub: 'admin-1', tv: 0, uname: 'admin' });
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('api.ipify.org')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ip: '203.0.113.7' }),
          text: async () => '',
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ error: false, api_log_id: 1 }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await invokeApp('GET', '/api/v1/debug/outbound-ip', undefined, {
      authorization: `Bearer ${token}`,
    });
    expect(res.status).toBe(200);
    const data = (res.body as Record<string, unknown>).data as Record<string, unknown>;
    expect(data).toBeDefined();
    expect(data.ip).toBe('203.0.113.7');
    vi.unstubAllGlobals();
  });
});

describe('Phase 1B — rate limiters (429 after limit)', () => {
  it('smsLimiter: 30 allowed, 31st is 429', async () => {
    await expectLimitedThenBlocked(smsLimiter, env.SMS_RATE_LIMIT_MAX);
  });

  it('exportLimiter: 5 allowed, 6th is 429', async () => {
    await expectLimitedThenBlocked(exportLimiter, env.EXPORT_RATE_LIMIT_MAX);
  });

  it('recoveryLimiter: 3 allowed, 4th is 429', async () => {
    await expectLimitedThenBlocked(recoveryLimiter, env.RECOVERY_RATE_LIMIT_MAX);
  });

  it('penaltyScanLimiter: 5 allowed, 6th is 429', async () => {
    await expectLimitedThenBlocked(penaltyScanLimiter, env.PENALTY_SCAN_RATE_LIMIT_MAX);
  });
});

describe('Phase 1B — recoveryLimiter on /auth/request-recovery and /auth/reset-password', () => {
  it('POST /auth/request-recovery: 3 pass validation (422), 4th is 429', async () => {
    for (let i = 0; i < env.RECOVERY_RATE_LIMIT_MAX; i++) {
      const res = await invokeApp('POST', '/api/v1/auth/request-recovery', {});
      expect(res.status).toBe(422);
    }
    const blocked = await invokeApp('POST', '/api/v1/auth/request-recovery', {});
    expect(blocked.status).toBe(429);
    expect((blocked.body as Record<string, unknown>).error).toMatchObject({ code: 'RATE_LIMITED' });
  });
});

describe('Phase 1C — GeezSMS token masking', () => {
  const TOKEN = 'abc+def=/&?xyz';

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.GEEZSMS_TOKEN;
  });

  it('never logs the raw token; logged URL has the token masked', async () => {
    process.env.GEEZSMS_TOKEN = TOKEN;
    const fetchMock = vi.fn(async (input: unknown) => {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ error: false, api_log_id: 7 }),
      } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const adapter = new GeezSmsAdapter();
    const result = await adapter.send({ to: '251911223344', message: 'hello', senderId: 'OneCo' });
    expect(result.success).toBe(true);

    // The real request URL contains the token (URL-encoded).
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(encodeURIComponent(TOKEN));

    // Logs never contain the raw token.
    const logged = logSpy.mock.calls.map((c) => c.join(' ')).join(' ');
    expect(logged).not.toContain(TOKEN);
    expect(logged).toContain('token=%5BMASKED%5D');
  });

  it('catch block logs neither the token nor the request URL', async () => {
    process.env.GEEZSMS_TOKEN = TOKEN;
    const fetchMock = vi.fn(async () => {
      throw new Error('fetch failed');
    });
    vi.stubGlobal('fetch', fetchMock);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const adapter = new GeezSmsAdapter();
    const result = await adapter.send({ to: '251911223344', message: 'hello', senderId: 'OneCo' });
    expect(result.success).toBe(false);

    const logged = logSpy.mock.calls.map((c) => c.join(' ')).join(' ');
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('api.geezsms.com');
  });
});
