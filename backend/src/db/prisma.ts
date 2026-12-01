import { PrismaClient, Prisma } from '@prisma/client';
import { isTest } from '../config/env';

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: isTest ? ['error'] : ['warn', 'error'],
  });

if (!isTest) globalForPrisma.prisma = prisma;

export type Tx = Prisma.TransactionClient;

/** Run fn inside a database transaction with a shared client. */
export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(fn, {
    // Serialise concurrent financial writes per row is handled by row locks;
    // keep transactions short and bounded.
    timeout: 15_000,
    maxWait: 5_000,
  });
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}

export { Prisma };
