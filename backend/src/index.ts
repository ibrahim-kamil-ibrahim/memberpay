import 'reflect-metadata';
import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';
import './jobs/handlers';
import { ensureScanJobs } from './jobs/scheduler';
import { reclaimStaleJobs, startQueueScheduler, stopQueueScheduler } from './queue';

const app = createApp();

let scanTimer: NodeJS.Timeout | null = null;
let workerBootTimer: NodeJS.Timeout | null = null;
let shuttingDown = false;

/**
 * Opens the Prisma connection pool up-front so the first HTTP requests of a
 * cold start don't pay for it (Render free: 0.1 vCPU, every ms counts).
 */
async function warmDatabasePool(): Promise<void> {
  const startedAt = Date.now();
  try {
    await Promise.all(Array.from({ length: 4 }, () => prisma.$queryRaw`SELECT 1`));
    logger.info({ ms: Date.now() - startedAt }, 'database pool warmed');
  } catch (err) {
    logger.warn({ err }, 'database pool warmup failed');
  }
}

/**
 * Embedded worker boot: stale-job reclaim + scan ensure + first scheduler
 * drain is 26+ queries. Running it in the listen callback made it compete
 * with the very first API requests, so it is deferred instead.
 */
async function startEmbeddedWorker(): Promise<void> {
  if (shuttingDown) return;
  try {
    await reclaimStaleJobs();
    await ensureScanJobs();
    await startQueueScheduler();
    scanTimer = setInterval(() => {
      void ensureScanJobs().catch((err) => logger.error({ err }, 'ensureScanJobs failed'));
    }, 60 * 60 * 1000);
    logger.info('embedded background worker started');
  } catch (err) {
    logger.error({ err }, 'Failed to start embedded background worker');
  }
}

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'MembaPay API listening');

  // First: warm the pool. Second (after 3s): let the worker boot once the
  // first requests have been served.
  void warmDatabasePool();
  if (env.WORKER_ENABLED === 'true') {
    workerBootTimer = setTimeout(() => {
      workerBootTimer = null;
      void startEmbeddedWorker();
    }, 3_000);
  }
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down gracefully');
  if (workerBootTimer) {
    clearTimeout(workerBootTimer);
    workerBootTimer = null;
  }
  if (scanTimer) clearInterval(scanTimer);
  await stopQueueScheduler();
  server.close(() => {
    void prisma.$disconnect().then(() => {
      logger.info('Database disconnected');
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 10_000);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
