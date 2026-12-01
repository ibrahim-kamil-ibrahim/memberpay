import { prisma } from '../db/prisma';
import { hashPassword } from '../lib/password';

async function main() {
  const existing = await prisma.admin.findFirst();
  if (existing) {
    console.log(`Admin already exists: ${existing.username} (${existing.id})`);
    return;
  }

  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'Admin@12345!';
  const fullName = process.env.ADMIN_FULL_NAME || 'MembaPay Administrator';
  const email = process.env.ADMIN_EMAIL || 'admin@membapay.local';

  const passwordHash = await hashPassword(password);
  const admin = await prisma.admin.create({
    data: { username, passwordHash, fullName, email, mustChangePassword: false },
  });
  console.log(`Initial admin created: ${admin.username} (${admin.id})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());

