import { Router, Request } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import * as settingsService from '../services/settingsService';
import { recordAudit } from '../services/auditService';

const router = Router();
router.use(requireAuth);

const updateSettingSchema = z.object({
  value: z.unknown(),
  description: z.string().max(300).optional(),
});

const paymentMethodsSchema = z.object({
  custom: z.array(z.string().min(1).max(60)).max(50),
});

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const all = await settingsService.getAllSettings();
    ok(res, settingsService.maskSettings(all));
  }),
);

router.get(
  '/sms-provider',
  asyncHandler(async (_req, res) => {
    const sms = await settingsService.getSmsProviderSettings();
    const masked = settingsService.maskSettings({ sms_provider: sms });
    ok(res, masked.sms_provider);
  }),
);

router.put(
  '/sms-provider',
  asyncHandler(async (req: Request, res) => {
    const current = await settingsService.getSmsProviderSettings();
    const body = (req.body ?? {}) as Partial<settingsService.SmsProviderSettings>;
    const merged: settingsService.SmsProviderSettings = {
      ...current,
      ...body,
      // Preserve existing secrets if masked placeholder or empty string wasn't intended to clear
      apiKey: body.apiKey && !body.apiKey.includes('***') ? body.apiKey : body.apiKey === '' ? '' : current.apiKey,
      apiSecret: body.apiSecret && !body.apiSecret.includes('***') ? body.apiSecret : body.apiSecret === '' ? '' : current.apiSecret,
    };
    await settingsService.setSetting('sms_provider', merged, {
      adminId: req.adminId!,
      description: 'SMS gateway provider configuration',
    });
    await recordAudit({
      adminId: req.adminId!,
      action: 'SETTING_UPDATED',
      entityType: 'setting',
      entityId: 'sms_provider',
      after: { provider: merged.provider, name: merged.name, senderId: merged.senderId, endpoint: merged.endpoint },
      ip: req.clientIp,
    });
    const masked = settingsService.maskSettings({ sms_provider: merged });
    ok(res, masked.sms_provider);
  }),
);

router.get(
  '/reminders',
  asyncHandler(async (_req, res) => {
    const reminders = await settingsService.getReminders();
    ok(res, reminders);
  }),
);

router.put(
  '/reminders',
  asyncHandler(async (req: Request, res) => {
    const current = await settingsService.getReminders();
    const merged = { ...current, ...(req.body ?? {}) };
    await settingsService.setSetting('reminders', merged, { adminId: req.adminId! });
    await recordAudit({
      adminId: req.adminId!,
      action: 'SETTING_UPDATED',
      entityType: 'setting',
      entityId: 'reminders',
      after: merged,
      ip: req.clientIp,
    });
    ok(res, merged);
  }),
);

router.get(
  '/payment-methods',
  asyncHandler(async (_req, res) => {
    ok(res, await settingsService.getPaymentMethods());
  }),
);

router.put(
  '/payment-methods',
  validateBody(paymentMethodsSchema),
  asyncHandler(async (req: Request, res) => {
    const custom = [...new Set(req.body.custom.map((m: string) => m.trim()).filter((m: string) => m.length > 0))];
    const merged = { custom };
    await settingsService.setSetting('payment_methods', merged, {
      adminId: req.adminId!,
      description: 'Custom payment method names',
    });
    await recordAudit({
      adminId: req.adminId!,
      action: 'SETTING_UPDATED',
      entityType: 'setting',
      entityId: 'payment_methods',
      after: { custom },
      ip: req.clientIp,
    });
    ok(res, merged);
  }),
);

router.put(
  '/:key',
  validateBody(updateSettingSchema),
  asyncHandler(async (req: Request, res) => {
    const key = req.params.key;
    settingsService.assertSettingExists(key);
    await settingsService.setSetting(key, req.body.value, {
      adminId: req.adminId!,
      description: req.body.description,
    });
    // The value goes in masked so secrets (e.g. sms_provider keys) never
    // land in the audit trail in plain text.
    const maskedValue = settingsService.maskSettings({ [key]: req.body.value })[key];
    await recordAudit({
      adminId: req.adminId!,
      action: 'SETTING_UPDATED',
      entityType: 'setting',
      entityId: key,
      after: { key, value: maskedValue },
      ip: req.clientIp,
    });
    ok(res, { key, updated: true });
  }),
);

export default router;

