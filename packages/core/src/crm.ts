import { prisma, parseJson } from './db.js';
import { getDefaultPipeline } from './orgs.js';

export async function bestStageForLead(orgId: string, stageKey = 'new') {
  const pipeline = await getDefaultPipeline(orgId);
  if (!pipeline) return { pipeline: null, stage: null };
  const stage = pipeline.stages.find((s) => s.key === stageKey) ?? pipeline.stages[0];
  return { pipeline, stage };
}

export async function pipelineStageFor(orgId: string, stageKey: string) {
  return bestStageForLead(orgId, stageKey);
}

export async function primaryContactFor(businessId: string, orgId: string) {
  const contacts = await prisma.contact.findMany({
    where: { businessId, OR: [{ orgId }, { orgId: null }] },
    orderBy: [{ confidence: 'desc' }],
  });
  return (
    contacts.find((c) => c.email) ??
    contacts.find((c) => c.phone) ??
    contacts[0] ??
    null
  );
}

export async function saveLead(input: {
  orgId: string;
  userId: string;
  businessId: string;
  stageKey?: string;
  tags?: string[];
}) {
  const business = await prisma.business.findUnique({ where: { id: input.businessId } });
  if (!business) throw new Error('Business not found');
  const existing = await prisma.savedLead.findUnique({
    where: { orgId_businessId: { orgId: input.orgId, businessId: input.businessId } },
  });
  if (existing) return { lead: existing, created: false };

  const { pipeline, stage } = await bestStageForLead(input.orgId, input.stageKey ?? 'new');
  if (!pipeline || !stage) throw new Error('No pipeline configured');
  const score = await prisma.leadScore.findFirst({ where: { businessId: business.id }, orderBy: { createdAt: 'desc' } });

  const lead = await prisma.savedLead.create({
    data: {
      orgId: input.orgId,
      businessId: business.id,
      pipelineId: pipeline.id,
      stageId: stage.id,
      ownerId: input.userId,
      score: score?.score ?? null,
      tags: JSON.stringify(input.tags ?? []),
    },
  });
  await prisma.leadActivity.create({
    data: { orgId: input.orgId, savedLeadId: lead.id, userId: input.userId, type: 'CREATED', body: `Saved from discovery (score ${score?.score ?? 'n/a'}).` },
  });
  return { lead, created: true };
}

export async function moveLead(input: {
  orgId: string;
  userId: string;
  savedLeadId: string;
  stageKey: string;
}) {
  const lead = await prisma.savedLead.findFirst({
    where: { id: input.savedLeadId, orgId: input.orgId },
    include: { pipeline: { include: { stages: true } }, stage: true },
  });
  if (!lead) throw new Error('Lead not found in this workspace');
  const stage = lead.pipeline.stages.find((s) => s.key === input.stageKey);
  if (!stage) throw new Error('Unknown stage');
  if (stage.id === lead.stageId) return lead;
  const updated = await prisma.savedLead.update({ where: { id: lead.id }, data: { stageId: stage.id } });
  await prisma.leadActivity.create({
    data: {
      orgId: input.orgId,
      savedLeadId: lead.id,
      userId: input.userId,
      type: 'STAGE_CHANGED',
      body: `${lead.stage.name} → ${stage.name}`,
      meta: JSON.stringify({ from: lead.stage.key, to: stage.key }),
    },
  });
  return updated;
}

export function leadTags(value: string | null | undefined): string[] {
  return parseJson<string[]>(value ?? '[]', []);
}
