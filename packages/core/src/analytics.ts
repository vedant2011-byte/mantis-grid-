import { prisma, parseJson } from './db.js';
import { providerHealth } from './env.js';
import { campaignStats } from './campaigns.js';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

export async function getDashboard(orgId: string) {
  const [
    discovered,
    saved,
    qualified,
    enrichedContacts,
    activeCampaigns,
    sentMessages,
    repliedRecipients,
    allCampaignRecipients,
    wonLeads,
    account,
    recentLeads,
    recentSearches,
    recentCampaigns,
    tasks,
    scoreBuckets,
    industries,
    cities,
    pipelineStages,
    discoverySeries,
  ] = await Promise.all([
    prisma.searchResult.count({ where: { search: { orgId } } }),
    prisma.savedLead.count({ where: { orgId } }),
    prisma.savedLead.count({ where: { orgId, stage: { key: { in: ['qualified', 'interested', 'meeting', 'proposal', 'won'] } } } }),
    prisma.contact.count({ where: { business: { savedLeads: { some: { orgId } } }, email: { not: null } } }),
    prisma.campaign.count({ where: { orgId, status: { in: ['RUNNING', 'SCHEDULED'] } } }),
    prisma.campaignMessage.count({ where: { campaign: { orgId }, status: 'SENT' } }),
    prisma.campaignRecipient.count({ where: { campaign: { orgId }, status: 'REPLIED' } }),
    prisma.campaignRecipient.count({ where: { campaign: { orgId }, status: { in: ['SENT', 'DELIVERED', 'REPLIED', 'BOUNCED'] } } }),
    prisma.savedLead.count({ where: { orgId, stage: { key: 'won' } } }),
    prisma.creditAccount.findUnique({ where: { orgId } }),
    prisma.savedLead.findMany({
      where: { orgId },
      include: { business: true, stage: true },
      orderBy: { createdAt: 'desc' },
      take: 6,
    }),
    prisma.search.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 5 }),
    prisma.campaign.findMany({ where: { orgId }, include: { recipients: true }, orderBy: { createdAt: 'desc' }, take: 5 }),
    prisma.task.findMany({
      where: { orgId, status: 'OPEN' },
      include: { savedLead: { include: { business: true } } },
      orderBy: { dueAt: 'asc' },
      take: 6,
    }),
    prisma.leadScore.groupBy({
      by: ['category'],
      where: { business: { searchResults: { some: { search: { orgId } } } } },
      _count: { _all: true },
    }),
    prisma.business.groupBy({
      by: ['industry'],
      where: { searchResults: { some: { search: { orgId } } } },
      _count: { _all: true },
      orderBy: { _count: { industry: 'desc' } },
      take: 6,
    }),
    prisma.business.groupBy({
      by: ['city'],
      where: { searchResults: { some: { search: { orgId } } } },
      _count: { _all: true },
      orderBy: { _count: { city: 'desc' } },
      take: 6,
    }),
    prisma.pipelineStage.findMany({
      where: { pipeline: { orgId } },
      include: { _count: { select: { leads: true } } },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.search.findMany({
      where: { orgId, createdAt: { gte: daysAgo(13) } },
      select: { createdAt: true, resultCount: true },
    }),
  ]);

  const series: { date: string; leads: number; searches: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = daysAgo(i).toISOString().slice(0, 10);
    const daySearches = discoverySeries.filter((s) => s.createdAt.toISOString().slice(0, 10) === day);
    series.push({
      date: day,
      leads: daySearches.reduce((sum, s) => sum + s.resultCount, 0),
      searches: daySearches.length,
    });
  }

  const conversionRate = saved > 0 ? Number(((wonLeads / saved) * 100).toFixed(1)) : 0;
  const replyRate = allCampaignRecipients > 0 ? Number(((repliedRecipients / allCampaignRecipients) * 100).toFixed(1)) : 0;
  const creditsRemaining = account?.balance ?? 0;

  return {
    metrics: {
      discovered,
      saved,
      qualified,
      enrichedContacts,
      availableContacts: enrichedContacts,
      activeCampaigns,
      messagesSent: sentMessages,
      replyRate,
      meetings: await prisma.savedLead.count({ where: { orgId, stage: { key: 'meeting' } } }),
      won: wonLeads,
      conversionRate,
      creditsRemaining,
      creditsUsed: account?.lifetimeUsed ?? 0,
    },
    series,
    scoreDistribution: ['HOT', 'WARM', 'COOL', 'COLD'].map((category) => ({
      category,
      count: scoreBuckets.find((b) => b.category === category)?._count._all ?? 0,
    })),
    industries: industries.filter((i) => i.industry).map((i) => ({ label: i.industry as string, count: i._count._all })),
    cities: cities.filter((c) => c.city).map((c) => ({ label: c.city as string, count: c._count._all })),
    pipeline: pipelineStages.map((s) => ({ key: s.key, name: s.name, count: s._count.leads, color: s.color })),
    recentLeads: recentLeads.map((l) => ({
      id: l.id,
      businessId: l.businessId,
      name: l.business.name,
      city: l.business.city,
      score: l.score,
      stage: l.stage.name,
      stageKey: l.stage.key,
      createdAt: l.createdAt,
    })),
    recentSearches: recentSearches.map((s) => ({
      id: s.id,
      prompt: s.prompt,
      status: s.status,
      resultCount: s.resultCount,
      credits: s.actualCredits,
      createdAt: s.createdAt,
    })),
    recentCampaigns: await Promise.all(
      recentCampaigns.map(async (c) => ({
        id: c.id,
        name: c.name,
        channel: c.channel,
        status: c.status,
        stats: await campaignStats(c.id),
        createdAt: c.createdAt,
      })),
    ),
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.title,
      dueAt: t.dueAt,
      business: t.savedLead?.business.name ?? null,
      savedLeadId: t.savedLeadId,
    })),
    providers: providerHealth(),
    generatedAt: new Date().toISOString(),
  };
}

export async function listSearchResults(input: {
  orgId: string;
  searchId: string;
  page: number;
  pageSize: number;
  minScore?: number;
  websiteStatus?: string;
  signal?: string;
  sort?: 'score' | 'recent' | 'name';
}) {
  const search = await prisma.search.findFirst({ where: { id: input.searchId, orgId: input.orgId } });
  if (!search) return null;
  const where = {
    searchId: search.id,
    ...(input.minScore ? { score: { gte: input.minScore } } : {}),
    ...(input.websiteStatus ? { business: { websiteStatus: input.websiteStatus.toUpperCase() } } : {}),
    ...(input.signal ? { business: { signals: { some: { type: input.signal.toUpperCase() } } } } : {}),
  };
  const orderBy =
    input.sort === 'recent'
      ? [{ createdAt: 'desc' as const }]
      : input.sort === 'name'
        ? [{ business: { name: 'asc' as const } }]
        : [{ score: 'desc' as const }];
  const [rows, total] = await Promise.all([
    prisma.searchResult.findMany({
      where,
      include: {
        business: {
          include: {
            signals: true,
            contacts: { where: { OR: [{ orgId: input.orgId }, { orgId: null }] } },
            analyses: { orderBy: { createdAt: 'desc' }, take: 1 },
            savedLeads: { where: { orgId: input.orgId } },
          },
        },
      },
      orderBy,
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
    }),
    prisma.searchResult.count({ where }),
  ]);
  return { search, rows, total };
}

export async function listLeads(input: {
  orgId: string;
  page: number;
  pageSize: number;
  stageKey?: string;
  minScore?: number;
  q?: string;
  tag?: string;
}) {
  const where = {
    orgId: input.orgId,
    ...(input.stageKey ? { stage: { key: input.stageKey } } : {}),
    ...(input.minScore ? { score: { gte: input.minScore } } : {}),
    ...(input.q
      ? {
          business: {
            OR: [
              { name: { contains: input.q } },
              { city: { contains: input.q } },
              { phone: { contains: input.q } },
            ],
          },
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.savedLead.findMany({
      where,
      include: {
        business: { include: { signals: true, contacts: { where: { OR: [{ orgId: input.orgId }, { orgId: null }] } } } },
        stage: true,
      },
      orderBy: [{ lastActivityAt: 'desc' }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
    }),
    prisma.savedLead.count({ where }),
  ]);
  return { rows, total };
}

export async function getMapPins(orgId: string, filters: { signal?: string; minScore?: number; websiteStatus?: string }) {
  const rows = await prisma.business.findMany({
    where: {
      lat: { not: null },
      lng: { not: null },
      searchResults: { some: { search: { orgId } } },
      ...(filters.signal ? { signals: { some: { type: filters.signal.toUpperCase() } } } : {}),
      ...(filters.websiteStatus ? { websiteStatus: filters.websiteStatus.toUpperCase() } : {}),
    },
    include: {
      signals: true,
      savedLeads: { where: { orgId }, select: { id: true } },
      scores: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
    take: 800,
    orderBy: { updatedAt: 'desc' },
  });
  return rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      city: row.city,
      lat: row.lat,
      lng: row.lng,
      industry: row.industry,
      website: row.website,
      websiteStatus: row.websiteStatus,
      score: row.scores[0]?.score ?? null,
      signals: row.signals.map((s) => s.type),
      saved: row.savedLeads.length > 0,
    }))
    .filter((row) => (filters.minScore ? (row.score ?? 0) >= filters.minScore : true));
}

export async function getAdminOverview() {
  const [users, activeUsers, orgs, searches, businesses, creditsUsed, subscriptions, failedJobs, jobs, recentAudit] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { lastLoginAt: { gte: daysAgo(7) } } }),
    prisma.organization.count(),
    prisma.search.count(),
    prisma.business.count(),
    prisma.creditTransaction.aggregate({ where: { type: 'SPEND' }, _sum: { amount: true } }),
    prisma.subscription.groupBy({ by: ['planSlug'], _count: { _all: true } }),
    prisma.job.count({ where: { status: 'FAILED' } }),
    prisma.job.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }),
    prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 10, include: { user: true, org: true } }),
  ]);
  const revenue = await prisma.payment.aggregate({ where: { status: 'PAID' }, _sum: { amountInPaise: true } });
  const recentSignups = await prisma.user.findMany({ orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, email: true, name: true, createdAt: true, isAdmin: true, suspendedAt: true } });

  return {
    metrics: {
      users,
      activeUsers,
      organizations: orgs,
      searches,
      businesses,
      creditsConsumed: Math.abs(creditsUsed._sum.amount ?? 0),
      failedJobs,
      revenueInPaise: revenue._sum.amountInPaise ?? 0,
    },
    subscriptions: subscriptions.map((s) => ({ plan: s.planSlug, count: s._count._all })),
    jobs: jobs.map((j) => ({ id: j.id, type: j.type, status: j.status, progress: j.progress, stage: j.stage, attempts: j.attempts, lastError: j.lastError, createdAt: j.createdAt })),
    recentAudit: recentAudit.map((a) => ({
      id: a.id,
      action: a.action,
      entity: a.entity,
      entityId: a.entityId,
      at: a.createdAt,
      user: a.user?.email ?? 'system',
      org: a.org?.name ?? null,
      meta: parseJson<Record<string, unknown>>(a.meta, {}),
    })),
    recentSignups,
    providers: providerHealth(),
  };
}
