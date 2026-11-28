import { PrismaClient } from '@prisma/client';
import { PLANS } from '@grid/shared';
import { hashPassword } from '../src/crypto.js';
import { bootstrapOrganization } from '../src/orgs.js';

const prisma = new PrismaClient();

async function main() {
  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { slug: plan.slug },
      update: {
        name: plan.name,
        priceInPaise: plan.priceInPaise,
        credits: plan.credits,
        features: JSON.stringify(plan.features),
        sortOrder: plan.sortOrder,
      },
      create: {
        slug: plan.slug,
        name: plan.name,
        priceInPaise: plan.priceInPaise,
        credits: plan.credits,
        features: JSON.stringify(plan.features),
        sortOrder: plan.sortOrder,
      },
    });
  }

  const flags = [
    { key: 'whatsapp_outreach', description: 'Enable WhatsApp channel in campaign creation', enabled: false },
    { key: 'voice_outreach', description: 'AI voice calling (requires an authorized voice provider)', enabled: false },
    { key: 'advanced_enrichment', description: 'Contact-page enrichment beyond homepage extraction', enabled: true },
    { key: 'map_explorer', description: 'Geographic lead explorer', enabled: true },
    { key: 'ai_assistant', description: 'Workspace assistant with tool calling', enabled: true },
  ];
  for (const flag of flags) {
    await prisma.featureFlag.upsert({
      where: { key: flag.key },
      update: { description: flag.description },
      create: flag,
    });
  }

  const adminEmail = process.env.BOOTSTRAP_ADMIN_EMAIL;
  const adminPassword = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    const existing = await prisma.user.findUnique({ where: { email: adminEmail.toLowerCase() } });
    if (!existing) {
      const passwordHash = await hashPassword(adminPassword);
      const user = await prisma.user.create({
        data: {
          email: adminEmail.toLowerCase(),
          name: 'Platform admin',
          passwordHash,
          isAdmin: true,
          emailVerifiedAt: new Date(),
        },
      });
      await bootstrapOrganization({ name: 'Platform', ownerUserId: user.id });
      console.log(`Created bootstrap admin ${adminEmail}`);
    }
  }

  console.log('Seed complete: plans and feature flags are up to date.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
