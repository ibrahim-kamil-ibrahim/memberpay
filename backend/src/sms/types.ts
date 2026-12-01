/**
 * Provider independent SMS gateway.
 *
 * Any Ethiopian (or global) provider can be plugged in by changing the
 * `sms_provider` setting — no application code and no Flutter rebuild needed.
 * Credentials live only on the server and are never returned to the app.
 */

export interface SmsSendRequest {
  to: string; // E.164 without '+', e.g. 251911234567
  message: string;
  senderId?: string;
  reference?: string; // our idempotency / log id, forwarded when supported
}

export interface SmsSendResult {
  success: boolean;
  providerMessageId?: string;
  error?: string;
  raw?: unknown;
}

export interface SmsAdapter {
  readonly name: string;
  /** True when this adapter actually transmits to a carrier. */
  readonly delivers: boolean;
  send(request: SmsSendRequest): Promise<SmsSendResult>;
}

export interface HttpProviderConfig {
  endpoint: string;
  apiKey: string;
  apiSecret: string;
  senderId: string;
  authType: 'bearer' | 'basic' | 'apikey-header' | 'query';
  timeoutMs: number;
  /**
   * Request body template. Placeholders: {to} {message} {senderId} {reference}
   * Example: { "to": "{to}", "text": "{message}", "from": "{senderId}" }
   */
  payloadTemplate?: Record<string, unknown>;
  /** Dot path in the response holding the provider message id. */
  responseIdPath?: string;
  /** Dot path holding a success flag or status string. */
  statusPath?: string;
  /** Values in statusPath considered successful. */
  successValues?: string[];
}

export function renderPayload(
  template: Record<string, unknown>,
  values: Record<string, string>,
): Record<string, unknown> {
  const replace = (input: string): string =>
    input.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? values[key] : match));
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return replace(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v);
      return out;
    }
    return value;
  };
  return walk(template) as Record<string, unknown>;
}

export function getPath(obj: unknown, path: string): unknown {
  if (!path) return undefined;
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key];
    return undefined;
  }, obj);
}
