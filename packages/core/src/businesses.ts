import { DEFAULT_WEIGHTS, scoreLead, type SearchSpec, type ScoringWeights } from '@grid/shared';
import type { Business, Contact, WebsiteAnalysis } from '@prisma/client';
import { prisma, json, parseJson, slugify } from './db.js';
import type { ProviderBusiness } from './providers.js';
import { normalisePhone } from '@grid/shared';

/**
 * Merge a provider candidate into the canonical business table.
 * Rule: verified/high-confidence fields are never overwritten by lower
 * confidence data - lower confidence only fills gaps.
 */
export async function createOrMergeBusiness(
  candidate: ProviderBusiness,
  confidence = 0.7,
): Promise<{ business: Business; created: boolean }> {
  const website = candidate.website ?? null;
  const phone = candidate.phone ?? null;
  const domain = website ? safeHost(website) : null;

  let existing: Business | null = null;
  if (candidate.providerId) {
    existing = await prisma.business.findUnique({
      where: { source_sourceId: { source: candidate.provider, sourceId: candidate.providerId } },
    }).catch(() => null);
  }
  if (!existing && phone) {
    const digits = normalisePhone(phone);
    if (digits) {
      const rows = await prisma.business.findMany({
        where: { phone: { contains: digits.slice(0, 8) } },
        take: 3,
      });
      existing = rows.find((row) => normalisePhone(row.phone) === digits) ?? null;
    }
  }
  if (!existing && domain) {
    existing = await prisma.business.findFirst({ where: { website: { contains: domain } } });
  }
  if (!existing) {
    const sameCity = await prisma.business.findMany({
      where: { city: candidate.city ?? undefined },
      take: 60,
    });
    const { nameSimilarity } = await import('@grid/shared');
    existing = sameCity.find((row) => nameSimilarity(row.name, candidate.name) >= 0.88) ?? null;
  }

  if (existing) {
    const incomingIsBetter = confidence >= existing.confidence;
    const data: Record<string, unknown> = {};
    const fill = (key: keyof Business, value: unknown) => {
      if (value === null || value === undefined || value === '') return;
      if (existing![key] === null || existing![key] === undefined || existing![key] === '' || incomingIsBetter) {
        data[key] = value;
      }
    };
    fill('name', candidate.name);
    fill('industry', candidate.industry);
    fill('category', candidate.category);
    fill('description', candidate.description);
    fill('address', candidate.address);
    fill('city', candidate.city);
    fill('state', candidate.state);
    fill('country', candidate.country);
    fill('postalCode', candidate.postalCode);
    fill('lat', candidate.lat);
    fill('lng', candidate.lng);
    fill('website', website);
    fill('phone', phone);
    fill('email', candidate.email);
    fill('rating', candidate.rating);
    if ((candidate.reviewCount ?? 0) > (existing.reviewCount ?? 0)) data.reviewCount = candidate.reviewCount;
    if (!existing.hours && candidate.hours) data.hours = candidate.hours;
    data.confidence = Math.max(existing.confidence, confidence);
    data.lastVerifiedAt = new Date();
    if (website) data.websiteStatus = existing.websiteStatus === 'MISSING' ? 'PRESENT' : existing.websiteStatus;

    const business = await prisma.business.update({ where: { id: existing.id }, data: data as never });
    await recordSource(business.id, candidate);
    return { business, created: false };
  }

  const baseSlug = slugify(`${candidate.name}-${candidate.city ?? candidate.country ?? ''}`) || slugify(candidate.name) || 'business';
  let slug = baseSlug;
  let n = 1;
  while (await prisma.business.findFirst({ where: { slug } })) {
    slug = `${baseSlug}-${++n}`;
    if (n > 50) break;
  }

  const business = await prisma.business.create({
    data: {
      name: candidate.name,
      slug,
      industry: candidate.industry ?? null,
      category: candidate.category ?? null,
      description: candidate.description ?? null,
      address: candidate.address ?? null,
      city: candidate.city ?? null,
      state: candidate.state ?? null,
      country: candidate.country ?? null,
      postalCode: candidate.postalCode ?? null,
      lat: candidate.lat ?? null,
      lng: candidate.lng ?? null,
      website,
      phone,
      email: candidate.email ?? null,
      rating: candidate.rating ?? null,
      reviewCount: candidate.reviewCount ?? 0,
      hours: candidate.hours ?? null,
      source: candidate.provider,
      sourceId: candidate.providerId,
      confidence,
      websiteStatus: website ? 'UNKNOWN' : 'MISSING',
      lastVerifiedAt: new Date(),
    },
  });
  await recordSource(business.id, candidate);
  return { business, created: true };
}

function safeHost(website: string): string | null {
  try {
    return new URL(website).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

async function recordSource(businessId: string, candidate: ProviderBusiness) {
  if (!candidate.providerId) return;
  const existing = await prisma.businessSource.findFirst({
    where: { businessId, provider: candidate.provider, providerId: candidate.providerId },
  });
  if (existing) return;
  await prisma.businessSource.create({
    data: {
      businessId,
      provider: candidate.provider,
      providerId: candidate.providerId,
      raw: json(candidate.raw).slice(0, 20_000),
    },
  });
}

export async function latestAnalysis(businessId: string): Promise<WebsiteAnalysis | null> {
  return prisma.websiteAnalysis.findFirst({ where: { businessId }, orderBy: { createdAt: 'desc' } });
}

export async function recomputeScore(input: {
  businessId: string;
  orgId?: string | null;
  spec?: SearchSpec | null;
  weights?: ScoringWeights;
}) {
  const business = await prisma.business.findUnique({ where: { id: input.businessId } });
  if (!business) throw new Error('Business not found');
  const [signals, analysis, contacts] = await Promise.all([
    prisma.businessSignal.findMany({ where: { businessId: business.id } }),
    latestAnalysis(business.id),
    prisma.contact.findMany({ where: { businessId: business.id } }),
  ]);

  const weights = input.weights ?? DEFAULT_WEIGHTS;
  const result = scoreLead({
    business: {
      industry: business.industry,
      category: business.category,
      rating: business.rating,
      reviewCount: business.reviewCount,
      website: business.website,
      phone: business.phone,
      email: business.email,
      lat: business.lat,
      lng: business.lng,
      lastVerifiedAt: business.lastVerifiedAt,
    },
    signals: signals.map((s) => ({ type: s.type, confidence: s.confidence, relevance: s.relevance })),
    website: analysis
      ? {
          reachable: analysis.reachable,
          qualityScore: analysis.qualityScore,
          issues: parseJson<string[]>(analysis.issues, []).map((i: unknown) =>
            typeof i === 'string' ? i : String((i as { code?: string })?.code ?? ''),
          ),
        }
      : null,
    contacts: contacts.map((c: Contact) => ({ email: c.email, emailStatus: c.emailStatus, phone: c.phone })),
    spec: input.spec ?? null,
    weights,
  });

  const saved = await prisma.leadScore.create({
    data: {
      businessId: business.id,
      score: result.score,
      category: result.category,
      components: json({ components: result.components, weighted: result.weighted }),
      reasoning: json(result.reasoning),
      confidence: result.confidence,
      weightsVersion: `w:${weights.icp}/${weights.signals}/${weights.opportunity}/${weights.contact}/${weights.confidence}`,
    },
  });
  return { ...result, id: saved.id };
}

export function parseWeights(orgWeights: string | null | undefined): ScoringWeights {
  const parsed = parseJson<Partial<ScoringWeights>>(orgWeights ?? '{}', {});
  const merged = { ...DEFAULT_WEIGHTS, ...parsed };
  const total = merged.icp + merged.signals + merged.opportunity + merged.contact + merged.confidence;
  if (Math.abs(total - 1) > 0.02) return DEFAULT_WEIGHTS;
  return merged;
}
