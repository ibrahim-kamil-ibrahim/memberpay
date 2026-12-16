import { env } from '../config/env';
import { scrubToJson } from './redact';

/**
 * Optional error tracking. Active ONLY when SENTRY_DSN is configured;
 * otherwise a complete no-op (no network, no side effects).
 *
 * Events are scrubbed before leaving the process: Authorization headers,
 * tokens and phone numbers are masked (see lib/redact).
 */
export function captureException(err: unknown, context: Record<string, unknown> = {}): void {
  if (!env.SENTRY_DSN) return;
  try {
    const dsn = new URL(env.SENTRY_DSN);
    const projectId = dsn.pathname.replace(/^\//, '').split('/')[0];
    const key = dsn.username;
    if (!projectId || !key) return;

    const event = {
      message: err instanceof Error ? err.message : String(err),
      level: 'error',
      platform: 'node',
      timestamp: new Date().toISOString(),
      logger: 'membapay',
      extra: scrubToJson(context),
    };
    void fetch(`${dsn.origin}/api/${projectId}/store/?sentry_key=${encodeURIComponent(key)}&sentry_version=7`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: scrubToJson(event),
      signal: AbortSignal.timeout(3000),
    }).catch(() => undefined);
  } catch {
    // Reporting must never break the request that triggered it.
  }
}
