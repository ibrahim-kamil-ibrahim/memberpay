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

const server = app.listen(env.PORT, async () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'MembaPay API listening');

  if (env.WORKER_ENABLED === 'true') {
    try {
      await reclaimStaleJobs();
      await ensureScanJobs();
      await startQueueScheduler();
      scanTimer = setInterval(() => {
        void ensureScanJobs().catch((err) => logger.error({ err }, 'ensureScanJobs failed'));
      }, 60 * 60 * 1000);
    } catch (err) {
      logger.error({ err }, 'Failed to start embedded background worker');
    }
  }
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down gracefully');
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
