import { DEFAULT_SMS_PROVIDER, getSmsProviderSettings, SmsProviderSettings } from '../services/settingsService';
import { logger } from '../lib/logger';
import { ConsoleSmsAdapter } from './consoleAdapter';
import { HttpApiSmsAdapter } from './httpAdapter';
import { GeezSmsAdapter } from './geezSmsAdapter';
import type { SmsAdapter } from './types';

/**
 * Builds the configured adapter from the `sms_provider` setting.
 * Adding a new provider = adding an adapter class + selecting it in Settings.
 *
 * When SMS_ENABLED=true and GEEZSMS_TOKEN is set, GeezSMS is used as the
 * default live-delivery adapter (even if the DB setting is still 'console'),
 * so automatic reminders actually reach phones without manual configuration.
 */
export async function getAdapter(override?: Partial<SmsProviderSettings>): Promise<SmsAdapter> {
  const config: SmsProviderSettings = override
    ? { ...DEFAULT_SMS_PROVIDER, ...override }
    : await getSmsProviderSettings();

  // GeezSMS takes priority when enabled via environment variables.
  // SMS_PROVIDER=geezsms explicitly selects it; otherwise SMS_ENABLED=true
  // + a token is enough to get live delivery even if the DB setting lags.
  const geezSmsEnabled =
    process.env.SMS_ENABLED !== 'false' &&
    !!process.env.GEEZSMS_TOKEN &&
    (!process.env.SMS_PROVIDER || process.env.SMS_PROVIDER === 'geezsms');

  switch (config.provider) {
    case 'geezsms':
      return new GeezSmsAdapter();
    case 'http':
    case 'custom':
    case 'ethio':
    case 'telebirr':
    case 'afromessage':
      // Explicit env selection overrides a stale DB provider choice.
      if (process.env.SMS_PROVIDER === 'geezsms') return new GeezSmsAdapter();
      return new HttpApiSmsAdapter(
        {
          endpoint: config.endpoint,
          apiKey: config.apiKey,
          apiSecret: config.apiSecret,
          senderId: config.senderId,
          authType: config.authType,
          timeoutMs: config.timeoutMs,
          payloadTemplate: (config as unknown as { payloadTemplate?: Record<string, unknown> }).payloadTemplate,
          responseIdPath: (config as unknown as { responseIdPath?: string }).responseIdPath,
          statusPath: (config as unknown as { statusPath?: string }).statusPath,
          successValues: (config as unknown as { successValues?: string[] }).successValues,
        },
        config.provider,
      );
    case 'console':
    default:
      if (geezSmsEnabled) return new GeezSmsAdapter();
      logger.warn({ provider: config.provider }, 'Console SMS adapter selected — no live delivery. Set GEEZSMS_TOKEN env var for live delivery.');
      return new ConsoleSmsAdapter();
  }
}

export function adapterDelivers(config: SmsProviderSettings): boolean {
  const geezSmsEnabled =
    process.env.SMS_ENABLED !== 'false' &&
    !!process.env.GEEZSMS_TOKEN &&
    (!process.env.SMS_PROVIDER || process.env.SMS_PROVIDER === 'geezsms');
  if (geezSmsEnabled) return true;
  if (config.provider === 'geezsms') return true;
  return config.provider !== 'console';
}

export { GeezSmsAdapter } from './geezSmsAdapter';
export * from './types';
