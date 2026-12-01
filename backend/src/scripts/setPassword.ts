import { prisma } from '../db/prisma';
import { hashPassword } from '../lib/password';

async function main() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  const passwordHash = await hashPassword(password);

  const admin = await prisma.admin.update({
    where: { username },
    data: { passwordHash, failedLoginCount: 0, lockedUntil: null, mustChangePassword: false },
  });
  console.log(`Updated password for admin: ${admin.username} (${admin.id})`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());

