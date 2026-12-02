import { DEFAULT_SMS_PROVIDER, getSmsProviderSettings, SmsProviderSettings } from '../services/settingsService';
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
  const geezSmsEnabled =
    process.env.SMS_ENABLED === 'true' && !!process.env.GEEZSMS_TOKEN;

  switch (config.provider) {
    case 'geezsms':
      return new GeezSmsAdapter();
    case 'http':
    case 'custom':
    case 'ethio':
    case 'telebirr':
    case 'afromessage':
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
      // Fall back to GeezSMS if configured via env — otherwise console (no live delivery).
      if (geezSmsEnabled) return new GeezSmsAdapter();
      return new ConsoleSmsAdapter();
  }
}

export function adapterDelivers(config: SmsProviderSettings): boolean {
  if (config.provider === 'geezsms') return true;
  if (config.provider === 'console') {
    return process.env.SMS_ENABLED === 'true' && !!process.env.GEEZSMS_TOKEN;
  }
  return config.provider !== 'console';
}

export { GeezSmsAdapter } from './geezSmsAdapter';
export * from './types';
