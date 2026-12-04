const { prisma } = require('./dist/db/prisma');

async function main() {
  // List all members to find Ibrahim
  const members = await prisma.member.findMany({
    take: 100,
    orderBy: { fullName: 'asc' }
  });
  
  console.log('First 10 members:');
  members.slice(0, 10).forEach((m, i) => {
    console.log(i + '.', m.fullName, '|', m.phoneNumber, '|', m.id?.slice(0, 8) + '...');
  });
  
  // Find any member with Ibrahim in the name
  const ibrahimMembers = await prisma.member.findMany({
    where: { fullName: { contains: 'Ibrahim' } }
  });
  
  console.log('\nMembers with "Ibrahim" in name:', ibrahimMembers.length);
  ibrahimMembers.forEach(m => {
    console.log('-', m.fullName, '|', m.phoneNumber);
  });
  
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); });