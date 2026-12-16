import { prisma, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { toJson } from '../lib/serialize';

export type SettingsMap = Record<string, unknown>;

const cache = new Map<string, { value: unknown; expires: number }>();
const TTL_MS = 5_000;

export async function getSetting<T = unknown>(key: string, fallback: T): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const row = await prisma.setting.findUnique({ where: { key } });
  const value = row ? (row.value as unknown) : fallback;
  cache.set(key, { value, expires: Date.now() + TTL_MS });
  return value as T;
}

export async function getAllSettings(): Promise<SettingsMap> {
  const rows = await prisma.setting.findMany({ orderBy: { key: 'asc' } });
  const out: SettingsMap = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(
  key: string,
  value: unknown,
  options: { adminId?: string; description?: string; tx?: Tx } = {},
): Promise<void> {
  const client = options.tx ?? prisma;
  await client.setting.upsert({
    where: { key },
    update: { value: toJson(value) as never, updatedById: options.adminId ?? null },
    create: {
      key,
      value: toJson(value) as never,
      description: options.description ?? null,
      updatedById: options.adminId ?? null,
    },
  });
  cache.delete(key);
}

export async function getReminders(): Promise<ReminderSettings> {
  return getSetting<ReminderSettings>('reminders', DEFAULT_REMINDERS);
}

export interface ReminderSettings {
  enabled: boolean;
  dueReminderDaysBefore: number[];
  dueTodayReminder: boolean;
  overdueReminderEnabled: boolean;
  overdueReminderIntervalDays: number;
  overdueReminderHour: number;
  overdueMaxReminders: number | null;
  overdueReminderDaysAfter: number[];
  penaltyNotificationEnabled: boolean;
  confirmationSmsEnabled: boolean;
  scheduleChangeSmsEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
}

export const DEFAULT_REMINDERS: ReminderSettings = {
  enabled: true,
  dueReminderDaysBefore: [1],
  dueTodayReminder: true,
  overdueReminderEnabled: true,
  overdueReminderIntervalDays: 1,
  overdueReminderHour: 9,
  overdueMaxReminders: null,
  overdueReminderDaysAfter: [1, 2, 3, 4, 5, 6, 7],
  penaltyNotificationEnabled: true,
  confirmationSmsEnabled: true,
  scheduleChangeSmsEnabled: false,
  quietHoursStart: 21,
  quietHoursEnd: 7,
};

export interface SmsProviderSettings {
  provider: string;
  name: string;
  apiKey: string;
  apiSecret: string;
  senderId: string;
  endpoint: string;
  authType: 'bearer' | 'basic' | 'apikey-header' | 'query';
  timeoutMs: number;
  maxRetries: number;
  retryBackoffSeconds: number;
  encoding: 'auto' | 'GSM7' | 'UCS2';
}

export const DEFAULT_SMS_PROVIDER: SmsProviderSettings = {
  provider: 'console',
  name: 'Local console adapter',
  apiKey: '',
  apiSecret: '',
  senderId: '',
  endpoint: '',
  authType: 'bearer',
  timeoutMs: 15_000,
  maxRetries: 3,
  retryBackoffSeconds: 30,
  encoding: 'auto',
};

export async function getSmsProviderSettings(): Promise<SmsProviderSettings> {
  return getSetting<SmsProviderSettings>('sms_provider', DEFAULT_SMS_PROVIDER);
}

export async function getPenaltySettings(): Promise<{ enabled: boolean; graceResumeMode: 'resume' | 'restart' }> {
  const s = await getSetting<{ enabled?: boolean; graceResumeMode?: 'resume' | 'restart' }>('penalties', {
    enabled: true,
    graceResumeMode: 'resume',
  });
  return {
    enabled: s.enabled ?? true,
    graceResumeMode: s.graceResumeMode === 'restart' ? 'restart' : 'resume',
  };
}

export async function getPaymentSettings(): Promise<{
  overpaymentPolicy: 'credit' | 'reject';
  allowPartialPayments: boolean;
  receiptPrefix: string;
}> {
  return getSetting('payments', { overpaymentPolicy: 'credit', allowPartialPayments: true, receiptPrefix: 'RCP' });
}

export interface PaymentMethodsSettings {
  /** Admin-managed custom method names, shown next to the built-in methods. */
  custom: string[];
}

export async function getPaymentMethods(): Promise<PaymentMethodsSettings> {
  const s = await getSetting<{ custom?: unknown }>('payment_methods', { custom: [] });
  const custom = Array.isArray(s.custom)
    ? s.custom
        .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        .map((m) => m.trim().slice(0, 60))
    : [];
  return { custom: [...new Set(custom)] };
}

export function invalidateSettingsCache(): void {
  cache.clear();
}

/** Settings that contain secrets are masked before leaving the server. */
export function maskSettings(settings: SettingsMap): SettingsMap {
  const out: SettingsMap = JSON.parse(JSON.stringify(toJson(settings)));
  const sms = out.sms_provider as Record<string, unknown> | undefined;
  if (sms) {
    if (typeof sms.apiKey === 'string' && sms.apiKey) sms.apiKey = maskSecret(sms.apiKey);
    if (typeof sms.apiSecret === 'string' && sms.apiSecret) sms.apiSecret = maskSecret(sms.apiSecret);
  }
  return out;
}

export function maskSecret(value: string): string {
  if (value.length <= 6) return '******';
  return `${value.slice(0, 3)}${'*'.repeat(Math.min(12, value.length - 6))}${value.slice(-3)}`;
}

export function assertSettingExists(key: string): void {
  if (!key) throw errors.validation('Setting key is required');
}
