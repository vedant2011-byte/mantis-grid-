/**
 * Development helper: grant platform admin to an existing account.
 * Usage: npx tsx scripts/promote-admin.ts someone@example.com
 */
import { prisma } from '@grid/core';

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: npx tsx scripts/promote-admin.ts <email>');
    process.exitCode = 1;
    return;
  }
  const user = await prisma.user.update({ where: { email: email.toLowerCase() }, data: { isAdmin: true } });
  console.log(`Promoted ${user.email} to platform admin.`);
  await prisma.$disconnect();
}

void main();
