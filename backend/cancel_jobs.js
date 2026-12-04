const { prisma } = require('./dist/db/prisma');

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('ERROR: DATABASE_URL environment variable not set');
    process.exit(1);
  }
  prisma.setGlobalEnv({ DATABASE_URL: databaseUrl });
  
  // Cancel all pending/running SEND_SMS jobs
  const result = await prisma.notificationJob.updateMany({
    where: {
      type: 'SEND_SMS',
      status: { in: ['PENDING', 'RUNNING'] }
    },
    data: { status: 'CANCELLED' }
  });
  console.log('Cancelled SEND_SMS jobs:', result.count);
  
  // Also cancel any retry-sms jobs
  const retryResult = await prisma.notificationJob.updateMany({
    where: {
      type: 'RETRY_FAILED_SMS',
      status: { in: ['PENDING', 'RUNNING'] }
    },
    data: { status: 'CANCELLED' }
  });
  console.log('Cancelled RETRY_FAILED_SMS jobs:', retryResult.count);
  
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); process.exit(1); });