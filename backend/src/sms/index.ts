import { DEFAULT_SMS_PROVIDER, getSmsProviderSettings, SmsProviderSettings } from '../services/settingsService';
import { ConsoleSmsAdapter } from './consoleAdapter';
import { HttpApiSmsAdapter } from './httpAdapter';
import type { SmsAdapter } from './types';

/**
 * Builds the configured adapter from the `sms_provider` setting.
 * Adding a new provider = adding an adapter class + selecting it in Settings.
 */
export async function getAdapter(override?: Partial<SmsProviderSettings>): Promise<SmsAdapter> {
  const config: SmsProviderSettings = override
    ? { ...DEFAULT_SMS_PROVIDER, ...override }
    : await getSmsProviderSettings();
  switch (config.provider) {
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
      return new ConsoleSmsAdapter();
  }
}

export function adapterDelivers(config: SmsProviderSettings): boolean {
  return config.provider !== 'console';
}

export { GeezSmsAdapter } from './geezSmsAdapter';
export * from './types';
