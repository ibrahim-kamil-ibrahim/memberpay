const { prisma } = require('./dist/db/prisma');

async function main() {
  // Query schedule_occurrences for due_date = '2026-12-04'
  const occurrences = await prisma.scheduleOccurrence.findMany({
    where: { dueDate: new Date('2026-12-04T00:00:00.000Z') },
    include: { member: true }
  });
  
  console.log('schedule_occurrences with due_date = 2026-12-04:', occurrences.length);
  occurrences.forEach((row, i) => {
    console.log('\n--- Occurrence ' + i + ' ---');
    console.log('id:', row.id);
    console.log('memberId:', row.memberId);
    console.log('due_date:', row.due_date);
    console.log('status:', row.status);
    console.log('amountMinor:', row.amountMinor);
    console.log('paidMinor:', row.paidMinor);
    console.log('penaltyMinor:', row.penaltyMinor);
    console.log('waivedMinor:', row.waivedMinor);
    console.log('member fullName:', row.member?.fullName);
    console.log('member phone:', row.member?.phoneNumber);
  });
  
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); });