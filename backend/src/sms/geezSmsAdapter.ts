import { SmsAdapter, SmsSendRequest, SmsSendResult } from './types';

// GeezSMS API configuration
// POST endpoint: https://api.geezsms.com/api/v1/sms/send (form data)
// GET endpoint: https://api.geezsms.com/api/v1/sms/send?token=...&phone=...&msg=...&shortcode_id=...
const GEEZSMS_ENDPOINT = 'https://api.geezsms.com/api/v1/sms/send';

/**
 * Normalizes an Ethiopian phone number to 251 format for GeezSMS.
 * - Strips all non-digit characters and leading '+'.
 * - If number starts with '0' and has 9-10 digits, replaces leading '0' with '251'.
 * - Rejects empty, short (< 9 digits), or dummy placeholder numbers.
 */
function normalizeEthiopianPhone(phone: string): string {
  // Strip all non-digit characters and leading '+'
  let normalized = phone.replace(/^\+/g, '').replace(/\D/g, '');

  // Reject empty or very short numbers
  if (normalized.length < 9) {
    throw new Error(`Invalid phone number: ${phone}. Must be at least 9 digits after stripping.`);
  }

  // Reject dummy placeholder numbers (all zeros, etc.)
  if (/^0+$/.test(normalized) || /^2510*$/.test(normalized) || /^1+$/.test(normalized)) {
    throw new Error(`Invalid phone number: ${phone}. Detected dummy/placeholder number.`);
  }

  // If number starts with '0' and has 9-10 digits, replace leading '0' with '251'
  if (normalized.startsWith('0') && (normalized.length === 9 || normalized.length === 10)) {
    normalized = '251' + normalized.slice(1);
  }

  // Ensure it starts with '251' (Ethiopian format)
  // If it starts with '9' or '7' (mobile prefixes), prepend '251'
  if (!normalized.startsWith('251')) {
    // If it's a 9-10 digit number starting with 9 or 7, prepend 251
    if (/^[97]\d{8}$/.test(normalized) || /^[97]\d{9}$/.test(normalized)) {
      normalized = '251' + normalized;
    }
    // If it already has country code format, keep as is
    else if (normalized.startsWith('251')) {
      // already correct
    }
    else {
      throw new Error(`Could not normalize phone number: ${phone}. Expected Ethiopian format (e.g., 251912345678).`);
    }
  }

  return normalized;
}

/**
 * Splits a long message into chunks of max 153 characters for GeezSMS.
 * GeezSMS supports concatenated SMS - each chunk is 153 GSM-7 characters.
 */
function splitMessageIntoChunks(message: string): string[] {
  const MAX_CHUNK_SIZE = 153;
  const chunks: string[] = [];

  if (message.length <= MAX_CHUNK_SIZE) {
    chunks.push(message);
    return chunks;
  }

  // Split into 153-character chunks
  for (let i = 0; i < message.length; i += MAX_CHUNK_SIZE) {
    chunks.push(message.slice(i, i + MAX_CHUNK_SIZE));
  }

  return chunks;
}

export class GeezSmsAdapter implements SmsAdapter {
  readonly name = 'geezsms';
  readonly delivers = true;

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    const { to, message, senderId } = request;

    // Validate required parameters
    if (!to) {
      return { success: false, error: 'Recipient phone number is required' };
    }
    if (!message) {
      return { success: false, error: 'SMS message is required' };
    }

    let normalizedPhone: string;
    try {
      normalizedPhone = normalizeEthiopianPhone(to);
    } catch (err) {
      return { success: false, error: String(err) };
    }

    // Handle long messages by splitting into chunks
    const chunks = splitMessageIntoChunks(message);
    const results: Array<{ success: boolean; response: any }> = [];

    // Send each chunk sequentially using POST with form data
    for (let i = 0; i < chunks.length; i++) {
      const chunkMessage = chunks[i];

      // Use POST with FormData as per GeezSMS official docs
      const formData = new FormData();
      formData.set('token', process.env.GEEZSMS_TOKEN ?? '');
      formData.set('phone', normalizedPhone);
      formData.set('msg', chunkMessage);
      // shortcode_id is optional - GeezSMS uses default shortcode if not specified
      if (process.env.GEEZSMS_SENDER) {
        formData.set('shortcode_id', process.env.GEEZSMS_SENDER);
      }

      let timeoutId: NodeJS.Timeout | undefined;

      try {
        const controller = new AbortController();
        timeoutId = setTimeout(() => controller.abort(), 15_000);

        const response = await fetch(GEEZSMS_ENDPOINT, {
          method: 'POST',
          signal: controller.signal,
          body: formData,
          // Don't set Content-Type header - FormData sets it with boundary automatically
        });

        clearTimeout(timeoutId!);
        timeoutId = undefined;

        const text = await response.text();
        let parsed: any = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // Keep raw text if not valid JSON
        }

        // GeezSMS real success response (per official docs):
        // { "message_status": "success", "log": "async ...", "phone": "...", "message": "...", "api_log_id": ... }
        //
        // The server also returns a generic { "status": 200, "message": "GeezSMS Backend is running." }
        // for unauthenticated/invalid requests — that is NOT a successful send.
        const isSuccess =
          response.ok &&
          (parsed?.message_status === 'success' ||
            parsed?.message_status === 'accepted' ||
            parsed?.api_log_id !== undefined);

        const error = isSuccess
          ? null
          : parsed?.msg ||
            parsed?.message ||
            (typeof parsed?.error === 'string' ? parsed.error : null) ||
            `GeezSMS error (HTTP ${response.status}): ${text.slice(0, 200)}`;

        results.push({
          success: isSuccess,
          response: parsed,
        });

        if (error !== null) {
          console.error(`[GeezSMS] Chunk ${i + 1}/${chunks.length} error:`, error);
        }
      } catch (err) {
        clearTimeout(timeoutId!);
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[GeezSMS] Chunk ${i + 1}/${chunks.length} request failed:`, message);
        results.push({
          success: false,
          response: { error: message },
        });
      }
    }

    // Determine overall success: success only when ALL chunks succeed with no errors
    const allSuccess = results.every((r) => r.success);
    const anyError = results.some((r) => !r.success);

    if (allSuccess) {
      return {
        success: true,
        providerMessageId: `geezsms-${Date.now()}-${chunks.length}-chunks`,
        raw: {
          chunksSent: chunks.length,
          responses: results,
        },
      };
    } else if (anyError) {
      // Collect the first error message
      const firstError = results.find((r) => !r.success)?.response?.msg ||
        results.find((r) => !r.success)?.response?.message ||
        'GeezSMS chunk send failed';

      return {
        success: false,
        error: typeof firstError === 'string' ? firstError : JSON.stringify(firstError),
        raw: {
          chunksSent: chunks.length,
          responses: results,
        },
      };
    } else {
      return {
        success: false,
        error: 'Unknown GeezSMS error',
        raw: { chunksSent: chunks.length, responses: results },
      };
    }
  }
}