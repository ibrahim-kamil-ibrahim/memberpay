import { prisma, withTransaction, Tx } from '../db/prisma';
import { errors } from '../lib/errors';
import { logger } from '../lib/logger';
import { CalendarDate, formatDate, todayIn, toCalendarDate } from '../lib/dates';
import { formatMinor } from '../lib/money';
import { enqueueJob } from '../queue';
import { getAdapter } from '../sms';
import { getProviderHealth, recordSmsResult, ProviderHealth } from '../sms/providerHealth';
import { getReminders, getSmsProviderSettings } from './settingsService';
import type { SmsStatus, SmsType, Prisma } from '@prisma/client';

// ---------------------------------------------------------------------------
// Template rendering
// ---------------------------------------------------------------------------

export interface TemplateVars {
  member_name?: string;
  amount?: string;
  due_date?: string;
  penalty_amount?: string;
  outstanding_amount?: string;
  receipt_number?: string;
  [key: string]: string | undefined;
}

const MONEY_PLACEHOLDERS = new Set(['amount', 'penalty_amount', 'outstanding_amount', 'credit_amount']);

export function renderTemplate(body: string, vars: TemplateVars): string {
  // Money variables already carry the currency ("10.00 Birr"), so a literal
  // currency word right after a money placeholder would render as
  // "Birr Birr" / "Birr ETB". Drop just that redundant word.
  const normalized = body.replace(/\{(\w+)\}\s+(?:Birr|ETB)\b/gi, (match, key: string) =>
    MONEY_PLACEHOLDERS.has(key) ? `{${key}}` : match,
  );
  return normalized.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars && vars[key] !== undefined ? vars[key] as string : match));
}

export function moneyVar(minor: bigint, symbol = 'Birr'): string {
  return `${formatMinor(minor)} ${symbol}`;
}

export function dateVar(cd: CalendarDate): string {
  const [y, m, d] = cd.split('-');
  return `${d}/${m}/${y}`;
}

async function pickTemplate(messageType: SmsType, language: string): Promise<string | null> {
  const template = await prisma.smsTemplate.findFirst({
    where: { messageType, language, enabled: true },
    orderBy: { updatedAt: 'desc' },
  });
  return template?.body ?? null;
}

// ---------------------------------------------------------------------------
// Enqueueing
// ---------------------------------------------------------------------------

export interface EnqueueSmsInput {
  memberId?: string | null;
  recipient: string;
  message: string;
  messageType: SmsType;
  idempotencyKey: string;
  scheduledAt?: Date | null;
}

export interface EnqueueSmsResult {
  id: string;
  created: boolean;
}

/** Creates an sms_log row plus a persistent SEND_SMS job (duplicate safe). */
export async function enqueueSms(input: EnqueueSmsInput): Promise<EnqueueSmsResult> {
  const provider = await getSmsProviderSettings();

  try {
    const log = await prisma.smsLog.create({
      data: {
        memberId: input.memberId ?? null,
        recipient: input.recipient,
        message: input.message,
        messageType: input.messageType,
        status: 'QUEUED',
        provider: provider.provider,
        maxRetries: provider.maxRetries ?? 3,
        idempotencyKey: input.idempotencyKey,
        scheduledAt: input.scheduledAt ?? new Date(),
        encoded: detectEncoding(input.message),
        parts: countParts(input.message),
      },
    });
    await enqueueJob({
      type: 'SEND_SMS',
      runAt: input.scheduledAt ?? new Date(),
      payload: { smsLogId: log.id },
      idempotencyKey: `send-sms:${log.id}`,
      relatedType: 'sms_log',
      relatedId: log.id,
      maxAttempts: (provider.maxRetries ?? 3) + 1,
    });
    return { id: log.id, created: true };
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') {
      const existing = await prisma.smsLog.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } });
      if (existing) return { id: existing.id, created: false };
    }
    throw err;
  }
}

export function detectEncoding(message: string): 'GSM7' | 'UCS2' {
  // Basic GSM-7 detection: characters outside the default alphabet force UCS2.
  return /^[\x20-\x7E\r\nÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿ€]+$/u.test(message)
    ? 'GSM7'
    : 'UCS2';
}

export function countParts(message: string): number {
  const encoding = detectEncoding(message);
  if (encoding === 'GSM7') return message.length <= 160 ? 1 : Math.ceil(message.length / 153);
  return message.length <= 70 ? 1 : Math.ceil(message.length / 67);
}

/** Executes one SEND_SMS job. */
export async function processSmsLog(smsLogId: string): Promise<SmsStatus> {
  const log = await prisma.smsLog.findUnique({ where: { id: smsLogId } });
  if (!log) {
    // The row does not exist, so an update would throw P2025 before we could
    // return anything — and there is nothing to retry anyway. Log loudly and
    // return FAILED; the SEND_SMS handler turns this into a dead job.
    logger.error({ smsLogId }, 'SMS log not found — returning FAILED without touching the database');
    return 'FAILED' as const;
  }
  if (log.status === 'SENT' || log.status === 'DELIVERED' || log.status === 'SIMULATED' || log.status === 'CANCELLED') return log.status;

  const provider = await getSmsProviderSettings();
  const adapter = await getAdapter();

  const result = await adapter.send({
    to: log.recipient,
    message: log.message,
    senderId: provider.senderId || undefined,
    reference: log.id,
  });

  if (result.success) {
    // A non-delivering adapter (console) only records the message, so the row
    // becomes SIMULATED — never SENT/DELIVERED — and deliveredAt stays null.
    const simulated = !adapter.delivers;
    await prisma.smsLog.update({
      where: { id: log.id },
      data: {
        status: simulated ? 'SIMULATED' : 'SENT',
        sentAt: new Date(),
        provider: adapter.name,
        providerMessageId: result.providerMessageId ?? null,
        errorMessage: null,
        deliveredAt: null,
      },
    });
    recordSmsResult({ provider: adapter.name, delivers: adapter.delivers, success: true });
    return simulated ? 'SIMULATED' : 'SENT';
  }

  const retryCount = log.retryCount + 1;
  const canRetry = retryCount < log.maxRetries;
  await prisma.smsLog.update({
    where: { id: log.id },
    data: {
      status: canRetry ? 'QUEUED' : 'FAILED',
      retryCount,
      errorMessage: result.error?.slice(0, 1000) ?? 'Unknown provider error',
    },
  });
  recordSmsResult({
    provider: adapter.name,
    delivers: adapter.delivers,
    success: false,
    error: result.error ?? 'Unknown provider error',
  });

  if (canRetry) {
    const backoff = Math.min(3600, provider.retryBackoffSeconds * 2 ** retryCount);
    await enqueueJob({
      type: 'SEND_SMS',
      runAt: new Date(Date.now() + backoff * 1000),
      payload: { smsLogId: log.id },
      idempotencyKey: `send-sms:${log.id}:${retryCount}`,
      relatedType: 'sms_log',
      relatedId: log.id,
      maxAttempts: log.maxRetries + 1,
    });
  }
  throw new Error(result.error ?? 'SMS delivery failed');
}

// ---------------------------------------------------------------------------
// Automatic SMS used by the scheduler
// ---------------------------------------------------------------------------

async function buildMessage(
  messageType: SmsType,
  language: string,
  vars: TemplateVars,
): Promise<string> {
  const body = await pickTemplate(messageType, language);
  if (!body) throw errors.validation(`No enabled ${language} template for ${messageType}`);
  return renderTemplate(body, vars);
}

export interface AutoSmsInput {
  memberId: string;
  messageType: SmsType;
  vars: TemplateVars;
  /** unique key fragment that makes this send duplicate-safe */
  idempotencyKey: string;
}

export async function queueAutomaticSms(input: AutoSmsInput): Promise<EnqueueSmsResult | null> {
  const reminders = await getReminders();
  if (!reminders.enabled) {
    logger.warn({ memberId: input.memberId }, 'Auto SMS disabled: reminders.enabled is false');
    return null;
  }

  const member = await prisma.member.findUnique({ where: { id: input.memberId } });
  if (!member) {
    logger.warn({ memberId: input.memberId }, 'Auto SMS: member not found');
    return null;
  }
  if (member.status !== 'ACTIVE') {
    logger.warn({ memberId: input.memberId, status: member.status }, 'Auto SMS: member not ACTIVE');
    return null;
  }

  const language = member.preferredLanguage === 'en' ? 'en' : 'om';
  const message = await buildMessage(input.messageType, language, input.vars);

  // Single delivery path: persist the sms_log row FIRST (guarded by the
  // automatic idempotency key), then let the queue run it through
  // processSmsLog(). No direct network call happens here — a direct send used
  // to bypass the job queue, the retry/backoff logic and the idempotency flow,
  // and a timed-out response could fall back to a second send (duplicate SMS).
  const result = await enqueueSms({
    memberId: member.id,
    recipient: member.phoneNumber,
    message,
    messageType: input.messageType,
    idempotencyKey: input.idempotencyKey,
  });
  logger.info(
    { memberId: member.id, smsLogId: result.id, created: result.created, messageType: input.messageType },
    result.created ? 'Auto SMS enqueued' : 'Auto SMS already enqueued (duplicate)',
  );
  return result;
}

export async function getPreferredLanguage(): Promise<string> {
  const general = (await prisma.setting.findUnique({ where: { key: 'general' } }))?.value as
    | { language?: string }
    | undefined;
  return general?.language ?? 'om';
}

// ---------------------------------------------------------------------------
// Manual SMS
// ---------------------------------------------------------------------------

export interface ManualSmsInput {
  memberIds?: string[];
  allActive?: boolean;
  recipients?: string[]; // raw numbers (no member link)
  message?: string;
  templateKey?: string;
  language?: string;
  messageType?: SmsType;
}

export interface ManualSmsResult {
  queued: number;
  skipped: number;
  batchId: string;
  preview: string;
  results: Array<{ memberId?: string; recipient: string; status: 'QUEUED' | 'SKIPPED'; reason?: string }>;
}

export async function sendManualSms(
  input: ManualSmsInput,
  ctx: { adminId: string; ip?: string; userAgent?: string },
): Promise<ManualSmsResult> {
  const language = input.language ?? (await getPreferredLanguage());
  let message = input.message?.trim();

  if (!message && input.templateKey) {
    const template = await prisma.smsTemplate.findFirst({
      where: { key: input.templateKey, language, enabled: true },
    });
    if (!template) throw errors.notFound('Template not found for the selected language');
    message = template.body;
  }
  if (!message) throw errors.validation('Message or template is required');
  if (message.length > 1000) throw errors.validation('Message is too long (max 1000 characters)');

  let memberIds = input.memberIds ?? [];
  if (input.allActive) {
    const active = await prisma.member.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
    memberIds = active.map((m) => m.id);
  }

  const recipients: Array<{ memberId?: string; recipient: string }> = [];
  const results: ManualSmsResult['results'] = [];

  if (memberIds.length) {
    const members = await prisma.member.findMany({
      where: { id: { in: memberIds } },
      select: { id: true, phoneNumber: true, status: true, fullName: true },
    });
    for (const member of members) {
      if (member.status === 'ARCHIVED') {
        results.push({ memberId: member.id, recipient: member.phoneNumber, status: 'SKIPPED', reason: 'Archived member' });
        continue;
      }
      recipients.push({ memberId: member.id, recipient: member.phoneNumber });
    }
  }
  for (const raw of input.recipients ?? []) {
    recipients.push({ recipient: raw });
  }
  if (!recipients.length) throw errors.validation('No recipients selected');

  const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const messageType: SmsType = input.messageType ?? 'MANUAL';
  let queued = 0;
  let skipped = 0;

  for (const target of recipients) {
    const finalMessage = renderTemplate(message, {
      member_name: target.memberId ? (await prisma.member.findUnique({ where: { id: target.memberId }, select: { fullName: true } }))?.fullName ?? '' : '',
    });
    const res = await enqueueSms({
      memberId: target.memberId ?? null,
      recipient: target.recipient,
      message: finalMessage,
      messageType,
      idempotencyKey: `manual:${batchId}:${target.memberId ?? target.recipient}`,
    });
    if (res.created) queued += 1;
    else skipped += 1;
    results.push({
      ...(target.memberId ? { memberId: target.memberId } : {}),
      recipient: target.recipient,
      status: res.created ? 'QUEUED' : 'SKIPPED',
      ...(res.created ? {} : { reason: 'Duplicate message' }),
    });
  }

  const { recordAudit } = await import('./auditService');
  await recordAudit({
    adminId: ctx.adminId,
    action: 'SMS_MANUAL_SENT',
    entityType: 'sms_batch',
    entityId: batchId,
    metadata: { queued, skipped, recipients: recipients.length, messageType, language },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return { queued, skipped, batchId, preview: message, results };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface SmsLogDto {
  id: string;
  memberId: string | null;
  memberName?: string;
  recipient: string;
  message: string;
  messageType: SmsType;
  status: SmsStatus;
  provider: string | null;
  providerMessageId: string | null;
  retryCount: number;
  errorMessage: string | null;
  encoded: string;
  parts: number;
  sentAt: string | null;
  createdAt: string;
}

export function smsLogToDto(l: {
  id: string;
  memberId: string | null;
  recipient: string;
  message: string;
  messageType: SmsType;
  status: SmsStatus;
  provider: string | null;
  providerMessageId: string | null;
  retryCount: number;
  errorMessage: string | null;
  encoded: string;
  parts: number;
  sentAt: Date | null;
  createdAt: Date;
  member?: { fullName: string } | null;
}): SmsLogDto {
  return {
    id: l.id,
    memberId: l.memberId,
    memberName: l.member?.fullName ?? undefined,
    recipient: l.recipient,
    message: l.message,
    messageType: l.messageType,
    status: l.status,
    provider: l.provider,
    providerMessageId: l.providerMessageId,
    retryCount: l.retryCount,
    errorMessage: l.errorMessage,
    encoded: l.encoded,
    parts: l.parts,
    sentAt: l.sentAt?.toISOString() ?? null,
    createdAt: l.createdAt.toISOString(),
  };
}

export async function listSmsLogs(query: {
  memberId?: string;
  status?: SmsStatus;
  messageType?: SmsType;
  page?: number;
  pageSize?: number;
}): Promise<{ items: SmsLogDto[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 25));
  const where: Prisma.SmsLogWhereInput = {};
  if (query.memberId) where.memberId = query.memberId;
  if (query.status) where.status = query.status;
  if (query.messageType) where.messageType = query.messageType;

  const [total, rows] = await Promise.all([
    prisma.smsLog.count({ where }),
    prisma.smsLog.findMany({
      where,
      include: { member: { select: { fullName: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    items: rows.map(smsLogToDto),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function getSmsStats(from?: CalendarDate, to?: CalendarDate): Promise<{
  total: number;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
  deliveredRate: number;
  providerDeliversLive: boolean;
  providerHealth: ProviderHealth;
  failedJobs: number;
}> {
  const where: Prisma.SmsLogWhereInput = {};
  if (from || to) {
    where.createdAt = {
      ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
      ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
    };
  }
  const [total, byStatus, byType, failedJobs] = await Promise.all([
    prisma.smsLog.count({ where }),
    prisma.smsLog.groupBy({ by: ['status'], _count: true, where }),
    prisma.smsLog.groupBy({ by: ['messageType'], _count: true, where }),
    prisma.notificationJob.count({ where: { status: 'FAILED', type: 'SEND_SMS' } }),
  ]);
  const statusMap: Record<string, number> = {};
  for (const s of byStatus) statusMap[s.status] = s._count;
  const typeMap: Record<string, number> = {};
  for (const t of byType) typeMap[t.messageType] = t._count;
  const delivered = (statusMap.DELIVERED ?? 0) + (statusMap.SENT ?? 0);
  // SIMULATED rows are recordings, not deliveries: keep them in byStatus but
  // out of the delivered-rate denominator.
  const simulated = statusMap.SIMULATED ?? 0;
  const liveTotal = total - simulated;
  const provider = await getSmsProviderSettings();
  return {
    total,
    byStatus: statusMap,
    byType: typeMap,
    deliveredRate: liveTotal > 0 ? Math.round((delivered / liveTotal) * 1000) / 10 : 0,
    providerDeliversLive: provider.provider !== 'console',
    providerHealth: await getProviderHealth(),
    failedJobs,
  };
}

// ---------------------------------------------------------------------------
// GeezSMS Integration
// ---------------------------------------------------------------------------

/**
 * Sends SMS via GeezSMS provider.
 * - Honors SMS_ENABLED env var (skips if not 'true')
 * - Validates and normalizes Ethiopian phone numbers
 * - Splits long messages (>160 chars) into 153-char chunks
 * - Logs each send attempt to sms_logs
 * - Returns result with success status and provider response
 */
export async function sendSmsGeezSms(phone: string, message: string): Promise<{
  success: boolean;
  error?: string;
  provider: string;
  rawResponse?: unknown;
  timestamp: Date;
}> {
  // Safe check: skip without crashing unless explicitly enabled.
  // SMS_PROVIDER=geezsms is an explicit opt-in even if SMS_ENABLED is unset.
  const explicitlySelected = process.env.SMS_PROVIDER === 'geezsms';
  if (process.env.SMS_ENABLED !== 'true' && !explicitlySelected) {
    logger.warn({ phone }, 'SMS sending disabled via configuration (SMS_ENABLED !== true && SMS_PROVIDER !== geezsms)');
    return {
      success: false,
      error: 'SMS sending disabled via configuration (SMS_ENABLED !== true)',
      provider: 'geezsms',
      rawResponse: null,
      timestamp: new Date(),
    };
  }

  // Check for required GeezSMS credentials
  if (!process.env.GEEZSMS_TOKEN) {
    logger.error({ phone }, 'GeezSMS token not configured (GEEZSMS_TOKEN missing)');
    return {
      success: false,
      error: 'GeezSMS token not configured (GEEZSMS_TOKEN missing)',
      provider: 'geezsms',
      rawResponse: null,
      timestamp: new Date(),
    };
  }

  logger.debug({ phone }, 'Sending SMS via GeezSMS adapter');

  // Import GeezSMS adapter
  const { GeezSmsAdapter } = await import('../sms');
  const adapter = new GeezSmsAdapter();

  try {
    // Send via GeezSMS adapter
    const result = await adapter.send({
      to: phone,
      message,
      senderId: process.env.GEEZSMS_SENDER,
    });

    const timestamp = new Date();

    if (result.success) {
      // Log successful send attempt
      recordSmsResult({ provider: adapter.name, delivers: true, success: true });
      try {
        const { prisma } = await import('../db/prisma');
        await prisma.smsLog.create({
          data: {
            recipient: phone,
            message,
            messageType: 'MANUAL', // GeezSMS manual send type
            provider: adapter.name,
            status: 'SENT',
            sentAt: timestamp,
            errorMessage: null,
            idempotencyKey: `geezsms-${Date.now()}`,
          },
        });
      } catch (logErr) {
        // Logging must not break the pipeline
        logger.error({ err: logErr, phone }, 'GeezSMS: Failed to log send attempt');
      }

      return {
        success: true,
        provider: adapter.name,
        rawResponse: result.raw,
        timestamp,
      };
    } else {
      // Log failed send attempt
      const errMsg = result.error ?? 'Unknown GeezSMS error';
      logger.warn({ phone, error: errMsg, rawResponse: result.raw }, 'GeezSMS send returned non-success');
      recordSmsResult({ provider: adapter.name, delivers: true, success: false, error: errMsg });

      try {
        const { prisma } = await import('../db/prisma');
        await prisma.smsLog.create({
          data: {
            recipient: phone,
            message,
            messageType: 'MANUAL', // GeezSMS manual send type
            provider: adapter.name,
            status: 'FAILED',
            sentAt: timestamp,
            errorMessage: errMsg,
            idempotencyKey: `geezsms-${Date.now()}`,
          },
        });
      } catch (logErr) {
        // Logging must not break the pipeline
        logger.error({ err: logErr, phone }, 'GeezSMS: Failed to log send attempt');
      }

      return {
        success: false,
        error: errMsg,
        provider: adapter.name,
        rawResponse: result.raw,
        timestamp,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error({ phone, error: msg }, 'GeezSMS unexpected exception');
    recordSmsResult({ provider: 'geezsms', delivers: true, success: false, error: msg });

    // Log the error attempt
    try {
      const { prisma } = await import('../db/prisma');
      await prisma.smsLog.create({
        data: {
          recipient: phone,
          message,
          messageType: 'MANUAL', // GeezSMS manual send type
          provider: 'geezsms',
          status: 'FAILED',
          sentAt: new Date(),
          errorMessage: msg,
          idempotencyKey: `geezsms-${Date.now()}`,
        },
      });
    } catch (logErr) {
      // Logging must not break the pipeline
      logger.error({ err: logErr, phone }, 'GeezSMS: Failed to log error attempt');
    }

    return {
      success: false,
      error: msg,
      provider: 'geezsms',
      rawResponse: null,
      timestamp: new Date(),
    };
  }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface TemplateDto {
  id: string;
  key: string;
  name: string;
  language: string;
  messageType: SmsType;
  body: string;
  enabled: boolean;
  description: string | null;
  updatedAt: string;
}

export async function listTemplates(language?: string): Promise<TemplateDto[]> {
  const rows = await prisma.smsTemplate.findMany({
    where: language ? { language } : undefined,
    orderBy: [{ key: 'asc' }, { language: 'asc' }],
  });
  return rows.map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    language: t.language,
    messageType: t.messageType,
    body: t.body,
    enabled: t.enabled,
    description: t.description,
    updatedAt: t.updatedAt.toISOString(),
  }));
}

export async function updateTemplate(
  id: string,
  input: { body?: string; enabled?: boolean; name?: string },
  ctx: { adminId: string; ip?: string },
): Promise<TemplateDto> {
  const existing = await prisma.smsTemplate.findUnique({ where: { id } });
  if (!existing) throw errors.notFound('Template not found');
  if (input.body !== undefined && !input.body.trim()) throw errors.validation('Template body cannot be empty');

  await prisma.smsTemplate.update({
    where: { id },
    data: {
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
    },
  });
  const { recordAudit } = await import('./auditService');
  await recordAudit({
    adminId: ctx.adminId,
    action: 'SMS_TEMPLATE_UPDATED',
    entityType: 'sms_template',
    entityId: id,
    before: { body: existing.body, enabled: existing.enabled },
    after: input,
    ip: ctx.ip,
  });
  const updated = await prisma.smsTemplate.findUniqueOrThrow({ where: { id } });
  return {
    id: updated.id,
    key: updated.key,
    name: updated.name,
    language: updated.language,
    messageType: updated.messageType,
    body: updated.body,
    enabled: updated.enabled,
    description: updated.description,
    updatedAt: updated.updatedAt.toISOString(),
  };
}

export async function previewTemplate(
  key: string,
  language: string,
  memberId?: string,
): Promise<{ body: string; rendered: string }> {
  const template = await prisma.smsTemplate.findFirst({ where: { key, language } });
  if (!template) throw errors.notFound('Template not found');

  const vars: TemplateVars = {
    member_name: 'Abebe Kebede',
    amount: '250.00 Birr',
    due_date: dateVar(todayIn()),
    penalty_amount: '50.00 Birr',
    outstanding_amount: '300.00 Birr',
    receipt_number: 'RCP-2026-000123',
  };
  if (memberId) {
    const member = await prisma.member.findUnique({ where: { id: memberId }, select: { fullName: true } });
    if (member) vars.member_name = member.fullName;
  }
  return { body: template.body, rendered: renderTemplate(template.body, vars) };
}
