const { prisma } = require('./dist/db/prisma');

async function main() {
  await prisma.setting.upsert({
    where: { key: 'sms_provider' },
    update: {
      value: JSON.stringify({ provider: 'geezsms', name: 'GeezSMS adapter', apiKey: '', apiSecret: '', senderId: 'OneCo', endpoint: '', authType: 'bearer', timeoutMs: 15000, maxRetries: 3, retryBackoffSeconds: 30, encoding: 'auto' })
    },
    create: {
      key: 'sms_provider',
      value: JSON.stringify({ provider: 'geezsms', name: 'GeezSMS adapter', apiKey: '', apiSecret: '', senderId: 'OneCo', endpoint: '', authType: 'bearer', timeoutMs: 15000, maxRetries: 3, retryBackoffSeconds: 30, encoding: 'auto' })
    }
  });
  console.log('DB setting updated');
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); process.exit(1); });