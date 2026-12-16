import { SmsAdapter, SmsSendRequest, SmsSendResult } from './types';

/**
 * GeezSMS adapter — official API contract.
 *
 *   GET https://api.geezsms.com/api/v1/sms/send
 *       ?token=<GEEZSMS_TOKEN>
 *       &phone=2519xxxxxxxx          (international, no "+")
 *       &msg=<message text>          (URL-encoded)
 *       &sender=<GEEZSMS_SENDER>     (approved sender name)
 *       &shortcode_id=<...>          (optional, numeric shortcode only)
 *
 * Success : JSON with "error": false
 * Failure : JSON with "error": true and "msg" explaining why
 *           (e.g. "Unauthorized IP address", "Invalid sender", "Insufficient balance")
 *
 * The API token is read from the environment only — it is never hardcoded,
 * logged, printed, or echoed back to callers.
 */
const GEEZSMS_ENDPOINT = 'https://api.geezsms.com/api/v1/sms/send';
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_CHUNK_SIZE = 153; // GSM-7 concatenation: long messages are split into sequential chunks

/** Numbers that must never be messaged (dummy / placeholder). */
const DUMMY_NUMBERS = new Set([
  '0900000000',
  '09700000000',
  '251700000000',
  '251900000000', // normalized form of 0900000000
  '251000000000',
  '00000000000',
]);

/**
 * Phone normalization (exact contract rules):
 * - Strip everything except digits and a leading "+".
 * - Remove the leading "+".
 * - If it starts with "0" and has 9-10 digits, replace the leading "0" with "251".
 * - Final format must match /^251\d{9}$/.
 * - Dummy/placeholder numbers are rejected.
 */
function normalizePhone(raw: string): string {
  let phone = String(raw ?? '').replace(/[^0-9+]/g, '');
  if (phone.startsWith('+')) phone = phone.slice(1);

  if (DUMMY_NUMBERS.has(phone)) {
    throw new Error(`Invalid phone number: ${raw} (dummy/placeholder number)`);
  }

  if (phone.startsWith('0') && phone.length >= 9 && phone.length <= 10) {
    phone = '251' + phone.slice(1);
  }

  if (DUMMY_NUMBERS.has(phone)) {
    throw new Error(`Invalid phone number: ${raw} (dummy/placeholder number)`);
  }

  if (!/^251\d{9}$/.test(phone)) {
    throw new Error(`Invalid Ethiopian phone number: ${raw} (expected format 251XXXXXXXXX)`);
  }
  return phone;
}

/** Message is sent as-one-request to GeezSMS; the API handles long-message
   concatenation (chunks of 153-char GSM-7) on its side. No client-side
   chunking – a single GET with the full message text. */
function splitMessageIntoChunks(_message: string): string[] {
  return [_message];
}

interface ChunkOutcome {
  success: boolean;
  error: string | null;
  response: unknown;
}

export class GeezSmsAdapter implements SmsAdapter {
  readonly name = 'geezsms';
  readonly delivers = true;

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    const { to, message, senderId } = request;

    if (!to) return { success: false, error: 'Recipient phone number is required' };
    if (!message) return { success: false, error: 'SMS message is required' };

    // Contract: the token is required and comes only from the environment.
    // Reject a numeric-only token — it must be the token string, not a numeric ID.
    const token = process.env.GEEZSMS_TOKEN;
    if (!token) return { success: false, error: 'GeezSMS is not configured (GEEZSMS_TOKEN missing)' };
    if (/^\d+$/.test(token)) {
      return { success: false, error: 'Invalid GEEZSMS_TOKEN: token must be a string ID, not a numeric value' };
    }

    let phone: string;
    try {
      phone = normalizePhone(to);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }

    const sender = senderId || process.env.GEEZSMS_SENDER || 'OneCo';
    const shortcodeId = process.env.GEEZSMS_SHORTCODE_ID || '1525';

    // Send ONE request with the full message – GeezSMS handles
    // concatenated SMS (chunks of 153-char GSM-7) on its side.
    const params = new URLSearchParams();
    params.set('token', token);
    params.set('phone', phone);
    params.set('msg', message);
    if (sender) params.set('sender', sender);
    if (shortcodeId) params.set('shortcode_id', shortcodeId);

    try {
      const response = await fetch(`${GEEZSMS_ENDPOINT}?${params.toString()}`, {
        method: 'GET',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const text = await response.text();
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = undefined;
      }

      // Contract: success ⇔ HTTP OK and JSON "error": false.
      // Anything else (including generic non-error bodies) is a failure.
      const ok = response.ok && parsed?.error === false;
      const errMsg = ok
        ? null
        : typeof parsed?.msg === 'string'
          ? parsed.msg
          : typeof parsed?.message === 'string'
            ? parsed.message
            : `GeezSMS error (HTTP ${response.status}): ${text.slice(0, 200)}`;

      // Log every attempt: phone, status, provider response, timestamp.
      // Log the request URL with token masked — never the raw token.
      // Build the logged URL from a COPY of the params with the token
      // replaced by a mask. Never build a RegExp from the token.
      const maskedParams = new URLSearchParams();
      for (const [key, value] of params.entries()) {
        maskedParams.set(key, key === 'token' ? '[MASKED]' : value);
      }
      const maskedUrl = `${GEEZSMS_ENDPOINT}?${maskedParams.toString()}`;
      console.log(
        `[GeezSMS] attempt 1/1 url=${maskedUrl} phone=${phone} http=${response.status} ` +
          `ok=${ok} response=${text.slice(0, 200)} at=${new Date().toISOString()}`,
      );

      const outcomes: ChunkOutcome[] = [{ success: ok, error: errMsg, response: parsed ?? text }];

      if (ok) {
        const first = outcomes[0]?.response as { api_log_id?: number } | undefined;
        return {
          success: true,
          providerMessageId: first?.api_log_id != null ? String(first.api_log_id) : undefined,
          raw: { chunksSent: 1, responses: outcomes },
        };
      }

      const failed = outcomes.find((o) => !o.success);
      return {
        success: false,
        error: failed?.error || 'GeezSMS send failed',
        raw: { chunksSent: 1, responses: outcomes },
      };
    } catch (err) {
      const message_ = err instanceof Error ? err.message : String(err);
      console.log(
        `[GeezSMS] attempt 1/1 phone=${phone} request_failed=${message_} at=${new Date().toISOString()}`,
      );
      return {
        success: false,
        error: message_,
        raw: { chunksSent: 1, responses: { error: message_ } },
      };
    }
  }
}
