import { PLANS } from '@grid/shared';
import { prisma } from './db.js';
import { grantCredits } from './credits.js';

export const DEFAULT_STAGES = [
  { key: 'new', name: 'New', color: 'slate' },
  { key: 'qualified', name: 'Qualified', color: 'blue' },
  { key: 'contacted', name: 'Contacted', color: 'indigo' },
  { key: 'interested', name: 'Interested', color: 'amber' },
  { key: 'meeting', name: 'Meeting Scheduled', color: 'teal' },
  { key: 'proposal', name: 'Proposal Sent', color: 'orange' },
  { key: 'won', name: 'Won', color: 'green' },
  { key: 'lost', name: 'Lost', color: 'rose' },
];

function uniqueSlug(base: string) {
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'workspace';
  return `${slug}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Create an organization with owner membership, pipeline, credit account and free grant. */
export async function bootstrapOrganization(input: {
  name: string;
  ownerUserId: string;
  grantSignupCredits?: boolean;
}) {
  const plan = PLANS[0];
  const org = await prisma.organization.create({
    data: {
      name: input.name,
      slug: uniqueSlug(input.name),
      planSlug: plan.slug,
      memberships: { create: { userId: input.ownerUserId, role: 'OWNER' } },
      pipelines: {
        create: {
          name: 'Sales pipeline',
          isDefault: true,
          stages: {
            create: DEFAULT_STAGES.map((stage, index) => ({ ...stage, sortOrder: index })),
          },
        },
      },
      creditAccount: { create: { balance: 0 } },
      subscription: {
        create: {
          planSlug: plan.slug,
          status: 'ACTIVE',
          provider: 'internal',
          currentPeriodStart: new Date(),
          currentPeriodEnd: null,
        },
      },
    },
    include: { pipelines: { include: { stages: true } } },
  });

  if (input.grantSignupCredits !== false) {
    await grantCredits({
      orgId: org.id,
      userId: input.ownerUserId,
      operation: 'SIGNUP_GRANT',
      amount: plan.credits,
      type: 'GRANT',
      idempotencyKey: `signup:${org.id}`,
      note: 'Free plan starter credits',
    });
  }
  return org;
}

export async function getDefaultPipeline(orgId: string) {
  return prisma.pipeline.findFirst({
    where: { orgId },
    include: { stages: { orderBy: { sortOrder: 'asc' } } },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
}

export async function defaultStage(orgId: string) {
  const pipeline = await getDefaultPipeline(orgId);
  const stage = pipeline?.stages.find((s) => s.key === 'new') ?? pipeline?.stages[0];
  return { pipeline, stage };
}
