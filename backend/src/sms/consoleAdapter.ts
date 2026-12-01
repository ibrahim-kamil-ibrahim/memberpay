import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SmsAdapter, SmsSendRequest, SmsSendResult } from './types';

/**
 * Local console adapter — used until real provider credentials are entered.
 *
 * It records every message in the outbox log and reports success, but it does
 * NOT reach a mobile phone. The delivery status stored in sms_logs for this
 * adapter is 'SENT' with provider 'console' so the UI can clearly show that
 * live delivery requires provider credentials.
 */
export class ConsoleSmsAdapter implements SmsAdapter {
  readonly name = 'console';
  readonly delivers = false;

  private readonly outboxDir: string;

  constructor(outboxDir = join(process.cwd(), 'logs')) {
    this.outboxDir = outboxDir;
  }

  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      to: request.to,
      senderId: request.senderId,
      reference: request.reference,
      message: request.message,
      delivered: false,
      note: 'console adapter — no live carrier delivery',
    });
    try {
      mkdirSync(this.outboxDir, { recursive: true });
      appendFileSync(join(this.outboxDir, 'sms-outbox.log'), `${line}\n`, 'utf8');
    } catch {
      /* logging must never break the pipeline */
    }
    // eslint-disable-next-line no-console
    console.log(`[SMS:console] -> ${request.to}: ${request.message}`);
    return { success: true, providerMessageId: `console-${Date.now()}`, raw: { delivered: false } };
  }
}
