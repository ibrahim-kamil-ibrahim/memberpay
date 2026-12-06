import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { logger } from '../lib/logger';

/**
 * Lightweight in-memory health signal for the live SMS provider.
 *
 * Counts consecutive send failures. When the streak reaches
 * SMS_FAILURE_THRESHOLD (default 5) a loud error is logged — a run of
 * failures like this is usually an exhausted GeezSMS token balance or a
 * provider-side problem, not bad luck.
 *
 * No external service: state lives in memory, and before the first send of a
 * process it is derived from the recent sms_logs rows, so a restart keeps
 * the signal instead of starting from zero.
 *
 * Only adapters that actually deliver (`delivers === true`) are counted —
 * the console adapter records messages locally and says nothing about the
 * provider's health.
 */

export interface ProviderHealth {
  consecutiveFailures: number;
  lastError: string | null;
  lastSuccessAt: Date | null;
}

const state = {
  observed: false, // a live send has been recorded in this process
  consecutiveFailures: 0,
  lastError: null as string | null,
  lastSuccessAt: null as Date | null,
};

function threshold(): number {
  return env.SMS_FAILURE_THRESHOLD;
}

function snapshot(): ProviderHealth {
  return {
    consecutiveFailures: state.consecutiveFailures,
    lastError: state.lastError,
    lastSuccessAt: state.lastSuccessAt,
  };
}

/** Record the outcome of one send attempt (live providers only). */
export function recordSmsResult(input: {
  provider: string;
  delivers: boolean;
  success: boolean;
  error?: string | null;
}): void {
  if (!input.delivers) return;

  state.observed = true;
  if (input.success) {
    if (state.consecutiveFailures > 0) {
      logger.info(
        { provider: input.provider, failedFor: state.consecutiveFailures },
        'SMS provider recovered',
      );
    }
    state.consecutiveFailures = 0;
    state.lastError = null;
    state.lastSuccessAt = new Date();
    return;
  }

  state.consecutiveFailures += 1;
  state.lastError = input.error ?? 'Unknown provider error';

  const n = state.consecutiveFailures;
  const limit = threshold();
  if (n >= limit && n % limit === 0) {
    logger.error(
      { provider: input.provider, consecutiveFailures: n, threshold: limit, lastError: state.lastError },
      `possible token balance or provider problem: ${n} consecutive SMS failures`,
    );
  }
}

/**
 * Current health: the in-memory streak once this process has sent anything,
 * otherwise derived from the newest sms_logs rows so the signal survives a
 * restart.
 */
export async function getProviderHealth(): Promise<ProviderHealth> {
  if (state.observed) return snapshot();

  try {
    const recent = await prisma.smsLog.findMany({
      where: { status: { in: ['SENT', 'DELIVERED', 'FAILED'] } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        status: true,
        provider: true,
        errorMessage: true,
        sentAt: true,
        createdAt: true,
      },
    });

    let consecutiveFailures = 0;
    let lastError: string | null = null;
    let lastSuccessAt: Date | null = null;

    for (const row of recent) {
      if (row.provider === 'console') continue; // not a live send
      if (row.status === 'FAILED') {
        consecutiveFailures += 1;
        if (!lastError) lastError = row.errorMessage ?? 'Unknown provider error';
        continue;
      }
      lastSuccessAt = row.sentAt ?? row.createdAt; // newest live success ends the streak
      break;
    }
    return { consecutiveFailures, lastError, lastSuccessAt };
  } catch (err) {
    // Health must never break the stats endpoint.
    logger.warn({ err }, 'provider health derivation failed');
    return snapshot();
  }
}

/** Test hook: forget the in-memory streak (also models a process restart). */
export function resetProviderHealth(): void {
  state.observed = false;
  state.consecutiveFailures = 0;
  state.lastError = null;
  state.lastSuccessAt = null;
}
