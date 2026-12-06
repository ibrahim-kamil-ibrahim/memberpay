import { randomUUID } from 'node:crypto';
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { env } from '../config/env';
import type { JobStatus, JobType, NotificationJob, Prisma } from '@prisma/client';

/**
 * Persistent job queue backed by PostgreSQL.
 *
 *  * durability: rows live in notification_jobs — a server restart loses nothing
 *  * locking:    SELECT ... FOR UPDATE SKIP LOCKED, so N workers never collide
 *  * idempotency: unique idempotency_key prevents double scheduling
 *  * retries:    attempts/maxAttempts with exponential backoff
 *
 * BullMQ (Redis) is used as an optional dispatch layer when QUEUE_BACKEND=bullmq
 * (see startQueueScheduler) — job semantics stay identical either way.
 */

export interface EnqueueInput {
  type: JobType;
  runAt?: Date;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
  relatedType?: string;
  relatedId?: string;
  maxAttempts?: number;
}

export interface EnqueueResult {
  id: string;
  created: boolean;
}

export async function enqueueJob(input: EnqueueInput): Promise<EnqueueResult> {
  if (input.idempotencyKey) {
    const existing = await prisma.notificationJob.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true },
    });
    if (existing) return { id: existing.id, created: false };
  }
  try {
    const job = await prisma.notificationJob.create({
      data: {
        type: input.type,
        runAt: input.runAt ?? new Date(),
        payload: (input.payload ?? {}) as never,
        idempotencyKey: input.idempotencyKey ?? null,
        relatedType: input.relatedType ?? null,
        relatedId: input.relatedId ?? null,
        maxAttempts: input.maxAttempts ?? 5,
        status: 'PENDING',
      },
    });
    return { id: job.id, created: true };
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002' && input.idempotencyKey) {
      const existing = await prisma.notificationJob.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        select: { id: true },
      });
      if (existing) return { id: existing.id, created: false };
    }
    throw err;
  }
}

export async function cancelJobsFor(relatedType: string, relatedId: string): Promise<number> {
  const res = await prisma.notificationJob.updateMany({
    where: { relatedType, relatedId, status: { in: ['PENDING', 'RUNNING'] } },
    data: { status: 'CANCELLED' },
  });
  return res.count;
}

const WORKER_ID = `${process.pid}-${randomUUID().slice(0, 8)}`;

export async function claimJobs(limit = 10): Promise<NotificationJob[]> {
  const rows = await prisma.$queryRaw<NotificationJob[]>`
    UPDATE notification_jobs
    SET status = 'RUNNING',
        locked_at = now(),
        locked_by = ${WORKER_ID},
        attempts = attempts + 1,
        updated_at = now()
    WHERE id IN (
      SELECT id FROM notification_jobs
      WHERE status = 'PENDING' AND run_at <= now()
      ORDER BY run_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`;
  return rows;
}

export async function completeJob(id: string): Promise<void> {
  await prisma.notificationJob.update({
    where: { id },
    data: { status: 'COMPLETED' satisfies JobStatus, completedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
  });
}

export async function failJob(id: string, error: string): Promise<void> {
  const job = await prisma.notificationJob.findUnique({ where: { id } });
  if (!job) return;
  const exhausted = job.attempts >= job.maxAttempts;
  const backoffSeconds = Math.min(3600, 2 ** job.attempts * 15);
  await prisma.notificationJob.update({
    where: { id },
    data: exhausted
      ? { status: 'FAILED', lastError: error.slice(0, 2000), lockedAt: null, lockedBy: null }
      : {
          status: 'PENDING',
          lastError: error.slice(0, 2000),
          runAt: new Date(Date.now() + backoffSeconds * 1000),
          lockedAt: null,
          lockedBy: null,
        },
  });
}

/** Requeues jobs whose worker died mid-run (crash recovery after restart). */
export async function reclaimStaleJobs(staleMinutes = 5): Promise<number> {
  const cutoff = new Date(Date.now() - staleMinutes * 60_000);
  const res = await prisma.notificationJob.updateMany({
    where: { status: 'RUNNING', lockedAt: { lt: cutoff } },
    data: { status: 'PENDING', lockedAt: null, lockedBy: null },
  });
  if (res.count) logger.warn({ count: res.count }, 'reclaimed stale jobs');
  return res.count;
}

export async function getQueueStats(): Promise<Record<JobStatus | 'total', number>> {
  const grouped = await prisma.notificationJob.groupBy({ by: ['status'], _count: true });
  const out: Record<string, number> = { PENDING: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0, CANCELLED: 0, total: 0 };
  for (const g of grouped) {
    out[g.status] = g._count;
    out.total += g._count;
  }
  return out as Record<JobStatus | 'total', number>;
}

export async function cancelScanJobs(type: JobType): Promise<void> {
  await prisma.notificationJob.updateMany({
    where: { type, status: 'PENDING', relatedType: 'scan' },
    data: { status: 'CANCELLED' },
  });
}

export async function isJobPending(idempotencyKey: string): Promise<boolean> {
  const job = await prisma.notificationJob.findUnique({ where: { idempotencyKey } });
  return !!job && (job.status === 'PENDING' || job.status === 'RUNNING');
}

/**
 * Thrown by a handler when the job can never succeed (e.g. its payload row
 * no longer exists). runDueJobs() marks the job FAILED immediately instead
 * of retrying with backoff.
 */
export class DeadJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeadJobError';
  }
}

export type JobHandler = (job: NotificationJob) => Promise<void>;

const handlers = new Map<JobType, JobHandler>();

export function registerHandler(type: JobType, handler: JobHandler): void {
  handlers.set(type, handler);
}

export async function runDueJobs(limit = 10): Promise<{ processed: number; failed: number }> {
  await reclaimStaleJobs();
  const jobs = await claimJobs(limit);
  let failed = 0;
  for (const job of jobs) {
    const handler = handlers.get(job.type);
    try {
      if (!handler) throw new Error(`No handler registered for job type ${job.type}`);
      await handler(job);
      await completeJob(job.id);
    } catch (err) {
      failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof DeadJobError) {
        // Dead letter: no amount of retrying will fix this. Mark FAILED now.
        logger.error({ jobId: job.id, type: job.type, err: message }, 'job marked dead (no retry)');
        await prisma.notificationJob.update({
          where: { id: job.id },
          data: { status: 'FAILED', lastError: message.slice(0, 2000), lockedAt: null, lockedBy: null },
        });
        continue;
      }
      logger.error({ jobId: job.id, type: job.type, attempt: job.attempts, err: message }, 'job failed');
      await failJob(job.id, message);
    }
  }
  return { processed: jobs.length, failed };
}

// ---------------------------------------------------------------------------
// Scheduler: in-process interval (default) or BullMQ/Redis dispatch
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;
let bullmqClose: (() => Promise<void>) | null = null;

export async function startQueueScheduler(): Promise<void> {
  if (timer || bullmqClose) return;

  const tick = async (): Promise<void> => {
    try {
      await runDueJobs(10);
    } catch (err) {
      logger.error({ err }, 'queue tick failed');
    }
  };

  if (env.QUEUE_BACKEND === 'bullmq' && env.REDIS_URL) {
    try {
      const { Queue, Worker } = await import('bullmq');
      const connection = { url: env.REDIS_URL };
      const queue = new Queue('membapay-dispatch', { connection: connection as never });
      await queue.add(
        'bootstrap',
        {},
        { jobId: `bootstrap-${Date.now()}`, removeOnComplete: true, removeOnFail: true },
      );
      const worker = new Worker(
        'membapay-dispatch',
        async () => {
          await tick();
        },
        { connection: connection as never, concurrency: 1 },
      );
      // Redis wakes the worker up frequently; the durable state is still Postgres.
      const repeat = setInterval(() => {
        void queue.add('tick', {}, { jobId: `tick-${Date.now()}`, removeOnComplete: true, removeOnFail: true });
      }, 5_000);
      bullmqClose = async () => {
        clearInterval(repeat);
        await worker.close();
        await queue.close();
      };
      logger.info({ backend: 'bullmq' }, 'queue scheduler started');
    } catch (err) {
      logger.error({ err }, 'BullMQ unavailable, falling back to in-process scheduler');
      timer = setInterval(() => void tick(), 3_000);
    }
  } else {
    timer = setInterval(() => void tick(), 3_000);
    logger.info({ backend: 'postgres' }, 'queue scheduler started');
  }

  // First drain immediately.
  void runDueJobs(10);
}

export async function stopQueueScheduler(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (bullmqClose) {
    await bullmqClose();
    bullmqClose = null;
  }
}

export function currentWorkerId(): string {
  return WORKER_ID;
}

export type { NotificationJob, JobType };
export { Prisma };
