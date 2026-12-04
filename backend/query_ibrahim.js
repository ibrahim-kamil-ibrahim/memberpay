const { prisma } = require('./dist/db/prisma');

async function main() {
  // Find all schedule occurrences for Ibrahim Kamil
  // First, find Ibrahim's member ID by searching members
  const member = await prisma.member.findFirst({
    where: { fullName: 'Ibrahim Kamil' },
    select: { id: true }
  });
  
  if (!member) {
    console.log('Member Ibrahim Kamil not found');
    prisma.$disconnect();
    return;
  }
  
  console.log('Member ID:', member.id);
  
  // Find all payment occurrences for this member
  const occurrences = await prisma.scheduleOccurrence.findMany({
    where: { memberId: member.id },
    orderBy: { dueDate: 'asc' }
  });
  
  console.log('\nTotal occurrences for Ibrahim Kamil:', occurrences.length);
  occurrences.forEach((row, i) => {
    console.log('\n--- Occurrence ' + i + ' ---');
    console.log('ID:', row.id);
    console.log('Due Date:', row.dueDate);
    console.log('Status:', row.status);
    console.log('Grace Until:', row.graceUntil);
    console.log('Amount Minor:', row.amountMinor);
    console.log('Paid Minor:', row.paidMinor);
    console.log('Penalty Minor:', row.penaltyMinor);
    console.log('Waived Minor:', row.waivedMinor);
    console.log('Sequence:', row.sequence);
    console.log('Schedule Status:', row.schedule?.status);
  });
  
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); });