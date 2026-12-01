import 'reflect-metadata';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';
import './jobs/handlers';
import { ensureScanJobs } from './jobs/scheduler';
import { reclaimStaleJobs, startQueueScheduler, stopQueueScheduler } from './queue';

async function main(): Promise<void> {
  logger.info('Starting standalone MembaPay background worker');
  await reclaimStaleJobs();
  await ensureScanJobs();
  await startQueueScheduler();

  const scanTimer = setInterval(() => {
    void ensureScanJobs().catch((err) => logger.error({ err }, 'ensureScanJobs failed'));
  }, 60 * 60 * 1000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Worker shutting down');
    clearInterval(scanTimer);
    await stopQueueScheduler();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main();

