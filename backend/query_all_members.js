const { prisma } = require('./dist/db/prisma');

async function main() {
  // List ALL members
  const members = await prisma.member.findMany({
    take: 1000,
    orderBy: { fullName: 'asc' }
  });
  
  console.log('Total members:', members.length);
  console.log('\nALL members:');
  members.forEach((m, i) => {
    console.log(i + '. fullName:', m.fullName);
    console.log('   phoneNumber:', m.phoneNumber);
    console.log('   id:', m.id);
    console.log();
  });
  
  // Find members with 'ibrahim' in name (case-insensitive search)
  // Using raw SQL approach since Prisma contains might be case-sensitive
  const ibrahimMembers = await prisma.$queryRaw`
    SELECT id, fullName, phoneNumber FROM "Member" 
    WHERE "fullName" ILIKE '%ibrahim%'
  `;
  
  console.log('\nMembers with ILIKE %ibrahima%:', ibrahimMembers.length);
  ibrahimMembers.forEach((m, i) => {
    console.log(i + '. id:', m.id, '| fullName:', m.fullName, '| phone:', m.phoneNumber);
  });
  
  prisma.$disconnect();
}

main().catch(e => { console.error('Error:', e); prisma.$disconnect(); });