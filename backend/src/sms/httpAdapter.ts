import { HttpProviderConfig, getPath, renderPayload, SmsAdapter, SmsSendRequest, SmsSendResult } from './types';

const DEFAULT_TEMPLATE: Record<string, unknown> = {
  to: '{to}',
  message: '{message}',
  senderId: '{senderId}',
  reference: '{reference}',
};

/**
 * Generic HTTP SMS gateway adapter.
 *
 * Works with any provider that exposes a JSON HTTP API. Field names, auth
 * style and response mapping are all configuration, not code.
 */
export class HttpApiSmsAdapter implements SmsAdapter {
  readonly name: string;
  readonly delivers = true;

  constructor(
    private readonly config: HttpProviderConfig,
    name = 'http-api',
  ) {
    this.name = name;
  }

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    if (!this.config.endpoint) {
      return { success: false, error: 'SMS provider endpoint is not configured' };
    }

    const template = this.config.payloadTemplate ?? DEFAULT_TEMPLATE;
    const body = renderPayload(template, {
      to: request.to,
      message: request.message,
      senderId: this.config.senderId ?? '',
      reference: request.reference ?? '',
    });

    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    switch (this.config.authType) {
      case 'bearer':
        if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
        break;
      case 'basic':
        if (this.config.apiKey) {
          const secret = this.config.apiSecret || '';
          headers.Authorization = `Basic ${Buffer.from(`${this.config.apiKey}:${secret}`).toString('base64')}`;
        }
        break;
      case 'apikey-header':
        if (this.config.apiKey) {
          headers['X-Api-Key'] = this.config.apiKey;
          if (this.config.apiSecret) headers['X-Api-Secret'] = this.config.apiSecret;
        }
        break;
      case 'query':
        break;
    }

    let url = this.config.endpoint;
    if (this.config.authType === 'query' && this.config.apiKey) {
      const sep = url.includes('?') ? '&' : '?';
      url += `${sep}api_key=${encodeURIComponent(this.config.apiKey)}`;
      if (this.config.apiSecret) url += `&api_secret=${encodeURIComponent(this.config.apiSecret)}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs || 15_000);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* keep raw text */
      }

      if (!response.ok) {
        return {
          success: false,
          error: `Provider responded with HTTP ${response.status}: ${text.slice(0, 500)}`,
          raw: parsed,
        };
      }

      const statusValue = this.config.statusPath ? getPath(parsed, this.config.statusPath) : undefined;
      const successValues = this.config.successValues ?? ['ok', 'success', 'sent', 'accepted', '0', 0, true];
      const failedByStatus =
        statusValue !== undefined &&
        !successValues.some((v) => String(v).toLowerCase() === String(statusValue).toLowerCase());

      if (failedByStatus) {
        return { success: false, error: `Provider reported status: ${String(statusValue)}`, raw: parsed };
      }

      const providerMessageId = this.config.responseIdPath
        ? getPath(parsed, this.config.responseIdPath)
        : undefined;

      return {
        success: true,
        providerMessageId: providerMessageId === undefined || providerMessageId === null ? undefined : String(providerMessageId),
        raw: parsed,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { success: false, error: `SMS request failed: ${message}` };
    } finally {
      clearTimeout(timeout);
    }
  }
}
