import { prisma, parseJson } from './db.js';
import type { WebsiteAnalysisResult } from './website.js';

export async function getBusinessProfile(businessId: string, orgId: string) {
  const [business, signals, score, analysis, contacts, savedLead, sources, searches] = await Promise.all([
    prisma.business.findUnique({ where: { id: businessId } }),
    prisma.businessSignal.findMany({ where: { businessId }, orderBy: { relevance: 'desc' } }),
    prisma.leadScore.findFirst({ where: { businessId }, orderBy: { createdAt: 'desc' } }),
    prisma.websiteAnalysis.findFirst({ where: { businessId }, orderBy: { createdAt: 'desc' } }),
    prisma.contact.findMany({ where: { businessId, OR: [{ orgId }, { orgId: null }] }, orderBy: { confidence: 'desc' } }),
    prisma.savedLead.findUnique({ where: { orgId_businessId: { orgId, businessId } }, include: { stage: true } }),
    prisma.businessSource.findMany({ where: { businessId }, orderBy: { fetchedAt: 'desc' }, take: 10 }),
    prisma.searchResult.findMany({
      where: { businessId, search: { orgId } },
      include: { search: { select: { id: true, prompt: true, createdAt: true } } },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }),
  ]);
  if (!business) return null;

  return {
    ...business,
    social: parseJson<Record<string, string>>(business.social, {}),
    signals: signals.map((s) => ({ ...s, evidence: parseJson<Record<string, unknown>>(s.evidence, {}) })),
    score: score
      ? {
          ...score,
          components: parseJson<{ components?: Record<string, number>; weighted?: Record<string, number> }>(score.components, {}),
          reasoning: parseJson<string[]>(score.reasoning, []),
        }
      : null,
    analysis: analysis
      ? {
          ...analysis,
          technologies: parseJson<string[]>(analysis.technologies, []),
          issues: parseJson<WebsiteAnalysisResult['issues']>(analysis.issues, []),
          evidence: parseJson<WebsiteAnalysisResult['evidence']>(analysis.evidence, []),
          seo: parseJson<Record<string, unknown>>(analysis.seo, {}),
        }
      : null,
    contacts,
    savedLead,
    sources: sources.map((s) => ({
      id: s.id,
      provider: s.provider,
      providerId: s.providerId,
      fetchedAt: s.fetchedAt,
    })),
    foundInSearches: searches.map((r) => ({ id: r.search.id, prompt: r.search.prompt, createdAt: r.search.createdAt, score: r.score })),
  };
}

export type BusinessProfile = NonNullable<Awaited<ReturnType<typeof getBusinessProfile>>>;
