import http from 'node:http';
import { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

const app = createApp();

/**
 * In-process Express request helper that avoids binding TCP sockets,
 * allowing API route/middleware/validation tests to run in sandboxed environments.
 */
function invokeApp(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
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

    app(req, res, (err?: unknown) => {
      if (err) reject(err);
    });

    if (payload) req.push(payload);
    req.push(null);
  });
}

describe('MembaPay API security & routing', () => {
  it('rejects unauthenticated requests to protected endpoints with 401', async () => {
    const endpoints = [
      '/api/v1/dashboard',
      '/api/v1/members',
      '/api/v1/schedules',
      '/api/v1/payments',
      '/api/v1/penalties',
      '/api/v1/sms/logs',
      '/api/v1/reports',
      '/api/v1/settings',
      '/api/v1/admin/profile',
    ];
    for (const path of endpoints) {
      const res = await invokeApp('GET', path);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    }
  });

  it('returns 404 JSON envelope on unknown routes', async () => {
    const res = await invokeApp('GET', '/api/v1/nonexistent-endpoint');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect((res.body.error as Record<string, unknown>).code).toBe('NOT_FOUND');
  });

  it('validates login payload and rejects empty credentials with 422', async () => {
    const res = await invokeApp('POST', '/api/v1/auth/login', { username: '', password: '' });
    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect((res.body.error as Record<string, unknown>).code).toBe('VALIDATION_ERROR');
  });

  it('serves OpenAPI JSON specification', async () => {
    const res = await invokeApp('GET', '/api/docs.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect((res.body.paths as Record<string, unknown>)['/members']).toBeDefined();
  });
});
