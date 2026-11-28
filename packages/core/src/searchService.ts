import {
  buildSearchPlan,
  compareCandidates,
  parseSearchPrompt,
  searchSpecSchema,
  type SearchSpec,
} from '@grid/shared';
import { prisma, json, parseJson } from './db.js';
import { env } from './env.js';
import { generateJson, AiUnavailableError } from './ai.js';
import { createOrMergeBusiness, latestAnalysis, parseWeights, recomputeScore } from './businesses.js';
import { configuredProviders, geocode, type ProviderBusiness, type ProviderSearchOutcome } from './providers.js';
import { analyseWebsite } from './website.js';
import { detectSignalsFromAnalysis, missingWebsiteSignal } from './signals.js';
import { chargeCredits } from './credits.js';
import { updateJobProgress } from './jobs.js';

export function estimateCredits(limit: number) {
  return limit * 5;
}

/**
 * Turn a natural-language brief into a validated spec. Uses Gemini when
 * configured, otherwise the deterministic extractor. The returned `source` is
 * persisted so the UI can label AI vs heuristic parsing honestly.
 */
export async function planSearch(rawPrompt: string): Promise<{
  spec: SearchSpec;
  plan: ReturnType<typeof buildSearchPlan>;
  source: 'ai' | 'heuristic';
  warnings: string[];
  usage?: { inputTokens: number; outputTokens: number; model: string };
}> {
  const heuristic = parseSearchPrompt(rawPrompt);
  if (env.geminiApiKey) {
    try {
      const result = await generateJson<Record<string, unknown>>({
        system:
          'You convert a B2B sales brief into a structured discovery specification. Extract only what the user stated or what is directly implied. Never invent a city, industry or threshold. Put uncertainty in ambiguities. businessType is B2B or B2C only when stated. websiteStatus is one of any, missing, present, broken, outdated.',
        prompt: `Brief: ${rawPrompt}\n\nHeuristic draft (may be corrected): ${JSON.stringify(heuristic.spec)}`,
        schemaHint: JSON.stringify({
          industry: 'string',
          keywords: ['string'],
          location: { city: 'string|null', state: 'string|null', country: 'string', radiusKm: 'number', lat: 'number|null', lng: 'number|null' },
          websiteStatus: 'any|missing|present|broken|outdated',
          minReviews: 'number',
          maxReviews: 'number|null',
          minRating: 'number|null',
          buyingSignals: ['NO_WEBSITE|BROKEN_WEBSITE|POOR_WEBSITE|NO_SSL|NOT_MOBILE_FRIENDLY|NO_ANALYTICS|NO_AD_PIXEL|NO_ONLINE_BOOKING|NO_ONLINE_ORDERING|WEAK_SEO|WEAK_SOCIAL|RECENTLY_FUNDED|HIRING|EXPANDING|NEW_BUSINESS|LOW_REVIEW_VOLUME'],
          businessType: 'B2B|B2C|ANY',
          companySize: 'SOLO|SMALL|MEDIUM|LARGE|ANY',
          limit: 'number 1-500',
          language: 'string',
          notes: 'string',
          ambiguities: ['string'],
          confidence: 'number 0-1',
        }),
        temperature: 0.1,
      });
      const merged = { ...heuristic.spec, ...stripUnknown(result.data) };
      if (!merged.location || typeof merged.location !== 'object') merged.location = heuristic.spec.location;
      merged.location = { ...heuristic.spec.location, ...(merged.location as object) };
      const spec = searchSpecSchema.parse(merged);
      return { spec, plan: buildSearchPlan(spec), source: 'ai', warnings: spec.ambiguities, usage: result.usage };
    } catch (error) {
      if (!(error instanceof AiUnavailableError)) {
        // fall through to heuristic, but keep the failure visible to callers
        const fallback = parseSearchPrompt(rawPrompt);
        return {
          spec: fallback.spec,
          plan: buildSearchPlan(fallback.spec),
          source: 'heuristic',
          warnings: [...fallback.warnings, `AI planning failed: ${error instanceof Error ? error.message : 'unknown error'}`],
        };
      }
    }
  }
  return {
    spec: heuristic.spec,
    plan: buildSearchPlan(heuristic.spec),
    source: 'heuristic',
    warnings: heuristic.warnings,
  };
}

function stripUnknown(input: Record<string, unknown>) {
  const allowed = new Set(Object.keys(searchSpecSchema.shape));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) if (allowed.has(key)) out[key] = value;
  return out;
}

export type RunSearchOutcome = {
  status: 'COMPLETED' | 'FAILED' | 'CANCELED';
  resultCount: number;
  creditsCharged: number;
  providerSummary: ProviderSearchOutcome[];
  message?: string;
};

const ANALYSIS_CAP = 30;

/**
 * Executes a queued search. Runs only inside the worker; progress is written to
 * the Job row and the Search row so the UI can stream actual state.
 */
export async function runSearch(searchId: string, jobId?: string): Promise<RunSearchOutcome> {
  const search = await prisma.search.findUnique({ where: { id: searchId } });
  if (!search) throw new Error('Search not found');
  if (search.status === 'CANCELED') {
    return { status: 'CANCELED', resultCount: 0, creditsCharged: 0, providerSummary: [] };
  }
  const spec = searchSpecSchema.parse(parseJson<SearchSpec>(search.spec, parseSearchPrompt(search.prompt).spec));
  const org = await prisma.organization.findUnique({ where: { id: search.orgId } });
  if (!org) throw new Error('Organization not found');
  const weights = parseWeights(org.scoringWeights);

  const progress = async (pct: number, stage: string) => {
    await prisma.search.update({ where: { id: searchId }, data: { status: 'RUNNING' } }).catch(() => undefined);
    if (jobId) await updateJobProgress(jobId, pct, stage).catch(() => undefined);
  };

  await prisma.search.update({
    where: { id: searchId },
    data: { status: 'RUNNING', startedAt: new Date(), error: null },
  }).catch(() => undefined);

  try {
    await progress(5, 'resolving_area');
    let lat = spec.location.lat;
    let lng = spec.location.lng;
    if ((lat == null || lng == null) && (spec.location.city || spec.location.state)) {
      const geo = await geocode([spec.location.city, spec.location.state, spec.location.country].filter(Boolean).join(', '));
      if (geo) {
        lat = geo.lat;
        lng = geo.lng;
      }
    }
    if (lat == null || lng == null) {
      throw new Error(
        'Could not resolve the area to coordinates. Add a known city name (for example "Pune, India") or set coordinates on the search.',
      );
    }

    await progress(12, 'discovering');
    const providers = configuredProviders();
    if (providers.length === 0) {
      throw new Error(
        'No discovery provider is configured. Set GOOGLE_MAPS_API_KEY or enable OVERPASS to run live discovery.',
      );
    }

    const plan = buildSearchPlan(spec);
    const outcomes: ProviderSearchOutcome[] = [];
    const candidates: ProviderBusiness[] = [];

    // Providers run in parallel and each gets a hard deadline, so an unreachable
    // public endpoint cannot hold the whole run hostage.
    const PROVIDER_BUDGET_MS = 25_000;
    for (const [queryIndex, query] of plan.queries.entries()) {
      await progress(12 + Math.round((queryIndex / plan.queries.length) * 30), `discovering_${queryIndex + 1}_of_${plan.queries.length}`);
      await Promise.all(
        providers.map(async (provider) => {
          const started = Date.now();
          let timer: NodeJS.Timeout | undefined;
          try {
            const results = await Promise.race([
              provider.search({
                term: query.term,
                lat,
                lng,
                radiusKm: query.radiusKm,
                limit: query.limit,
                city: spec.location.city,
                country: spec.location.country,
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${provider.id} did not respond within ${PROVIDER_BUDGET_MS / 1000}s`)), PROVIDER_BUDGET_MS);
              }),
            ]);
            outcomes.push({ provider: provider.id, results, ms: Date.now() - started, live: true });
            candidates.push(...results);
          } catch (error) {
            outcomes.push({
              provider: provider.id,
              results: [],
              ms: Date.now() - started,
              live: true,
              error: error instanceof Error ? error.message : 'provider failed',
            });
          } finally {
            if (timer) clearTimeout(timer);
          }
        }),
      );
    }

    await progress(45, 'deduplicating');
    const unique: ProviderBusiness[] = [];
    for (const candidate of candidates) {
      const duplicate = unique.find((existing) =>
        compareCandidates(
          { name: existing.name, website: existing.website, phone: existing.phone, city: existing.city, lat: existing.lat, lng: existing.lng },
          { name: candidate.name, website: candidate.website, phone: candidate.phone, city: candidate.city, lat: candidate.lat, lng: candidate.lng },
        ).duplicate,
      );
      if (duplicate) {
        duplicate.website = duplicate.website ?? candidate.website;
        duplicate.phone = duplicate.phone ?? candidate.phone;
        duplicate.email = duplicate.email ?? candidate.email;
        duplicate.rating = duplicate.rating ?? candidate.rating;
        duplicate.reviewCount = duplicate.reviewCount ?? candidate.reviewCount;
        duplicate.address = duplicate.address ?? candidate.address;
      } else {
        unique.push(candidate);
      }
    }

    const providerAvailability = new Set(outcomes.filter((o) => !o.error && o.results.length > 0).map((o) => o.provider));
    await progress(58, 'analysing_websites');

    const analysedCount = Math.min(unique.length, ANALYSIS_CAP);
    const scored: { businessId: string; score: number; websiteStatus: string }[] = [];

    for (let index = 0; index < unique.length; index++) {
      const candidate = unique[index];
      const { business } = await createOrMergeBusiness(candidate, 0.7);
      let analysis = null;
      if (candidate.website && index < analysedCount) {
        try {
          const result = await analyseWebsite(candidate.website);
          analysis = await prisma.websiteAnalysis.create({
            data: {
              businessId: business.id,
              url: result.url,
              reachable: result.reachable,
              https: result.https,
              httpStatus: result.httpStatus,
              responseMs: result.responseMs,
              title: result.title,
              mobileFriendly: result.mobileFriendly,
              technologies: json(result.technologies),
              seo: json(result.seo),
              issues: json(result.issues),
              evidence: json(result.evidence),
              qualityScore: result.qualityScore,
              robotsAllowed: result.robotsAllowed,
              error: result.error,
            },
          });
          await prisma.business.update({
            where: { id: business.id },
            data: {
              websiteStatus: result.reachable ? 'PRESENT' : 'BROKEN',
              email: business.email ?? result.emails[0] ?? null,
              phone: business.phone ?? result.phones[0] ?? null,
              lastVerifiedAt: new Date(),
            },
          });
          const signals = detectSignalsFromAnalysis(result, {
            name: business.name,
            website: business.website,
            rating: business.rating,
            reviewCount: business.reviewCount,
          });
          for (const signal of signals) {
            await prisma.businessSignal.upsert({
              where: { businessId_type: { businessId: business.id, type: signal.type } },
              update: {
                description: signal.description,
                evidence: json(signal.evidence),
                sourceUrl: signal.sourceUrl,
                confidence: signal.confidence,
                relevance: signal.relevance,
                detectedAt: new Date(),
                expiresAt: signal.expiresAt,
              },
              create: {
                businessId: business.id,
                type: signal.type,
                description: signal.description,
                evidence: json(signal.evidence),
                sourceUrl: signal.sourceUrl,
                confidence: signal.confidence,
                relevance: signal.relevance,
                expiresAt: signal.expiresAt,
              },
            });
          }
          const emails = result.emails.slice(0, 2);
          for (const email of emails) {
            const exists = await prisma.contact.findFirst({ where: { businessId: business.id, email } });
            if (!exists) {
              await prisma.contact.create({
                data: {
                  businessId: business.id,
                  email,
                  emailStatus: 'SYNTAX_VALID',
                  sourceUrl: result.finalUrl ?? result.url,
                  source: 'website_html',
                  confidence: 0.6,
                  lastVerifiedAt: new Date(),
                },
              });
            }
          }
        } catch (error) {
          await prisma.business.update({ where: { id: business.id }, data: { websiteStatus: 'BROKEN' } }).catch(() => undefined);
        }
      } else if (!candidate.website && candidate.websiteKnown === false) {
        // The source cannot report websites: record that honestly instead of
        // asserting a missing website we have not verified.
        await prisma.business.update({ where: { id: business.id }, data: { websiteStatus: 'UNKNOWN' } });
      } else if (!candidate.website) {
        const signal = missingWebsiteSignal(candidate.provider === 'google_places' ? 'Google Places' : 'OpenStreetMap');
        await prisma.businessSignal.upsert({
          where: { businessId_type: { businessId: business.id, type: signal.type } },
          update: { description: signal.description, evidence: json(signal.evidence), detectedAt: new Date(), expiresAt: signal.expiresAt },
          create: {
            businessId: business.id,
            type: signal.type,
            description: signal.description,
            evidence: json(signal.evidence),
            confidence: signal.confidence,
            relevance: signal.relevance,
            expiresAt: signal.expiresAt,
          },
        });
        await prisma.business.update({ where: { id: business.id }, data: { websiteStatus: 'MISSING' } });
      }

      const scoredResult = await recomputeScore({ businessId: business.id, orgId: org.id, spec, weights });
      scored.push({ businessId: business.id, score: scoredResult.score, websiteStatus: (await prisma.business.findUnique({ where: { id: business.id } }))!.websiteStatus });
      if (index % 5 === 0) {
        await progress(58 + Math.round((index / Math.max(1, unique.length)) * 25), 'analysing_websites');
      }
    }

    await progress(85, 'filtering');
    const filtered: typeof scored = [];
    for (const row of scored) {
      const business = await prisma.business.findUnique({ where: { id: row.businessId } });
      if (!business) continue;
      if (spec.websiteStatus === 'missing' && (business.website || business.websiteStatus === 'UNKNOWN')) continue;
      if (spec.websiteStatus === 'present' && !business.website) continue;
      if (spec.websiteStatus === 'broken' && business.websiteStatus !== 'BROKEN') continue;
      if (spec.websiteStatus === 'outdated') {
        const analysis = await latestAnalysis(business.id);
        if (!analysis || analysis.qualityScore >= 55) continue;
      }
      if (spec.minRating != null && (business.rating ?? 0) < spec.minRating) continue;
      if (spec.minReviews > 0 && (business.reviewCount ?? 0) < spec.minReviews) continue;
      if (spec.buyingSignals.length > 0) {
        const signals = await prisma.businessSignal.findMany({ where: { businessId: business.id } });
        const types = new Set(signals.map((s) => s.type));
        if (!spec.buyingSignals.every((s) => types.has(s))) continue;
      }
      filtered.push(row);
    }

    const sorted = filtered.sort((a, b) => b.score - a.score);
    const account = await prisma.creditAccount.findUnique({ where: { orgId: org.id } });
    const balance = account?.balance ?? 0;
    const affordable = Math.floor(balance / 5);
    const take = Math.min(spec.limit, sorted.length, Math.max(0, affordable));

    await progress(95, 'saving');
    if (take === 0) {
      const reason =
        sorted.length === 0
          ? `No businesses matched after live discovery from ${[...providerAvailability].join(', ') || 'no provider'}. ${spec.minReviews > 0 ? 'The active provider does not supply review counts, so a review threshold cannot be satisfied - connect Google Places for review data.' : 'Try a wider radius or looser website filter.'}`
          : 'Not enough credits for any resulting lead. Top up to save results.';
      await prisma.search.update({
        where: { id: searchId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          resultCount: 0,
          actualCredits: 0,
          providerSummary: json(outcomes.map((o) => ({ provider: o.provider, found: o.results.length, ms: o.ms, error: o.error ?? null }))),
          error: sorted.length === 0 ? reason : null,
        },
      });
      return { status: 'COMPLETED', resultCount: 0, creditsCharged: 0, providerSummary: outcomes, message: reason };
    }

    const selected = sorted.slice(0, take);
    await prisma.$transaction(async (tx) => {
      await tx.searchResult.deleteMany({ where: { searchId } });
      let position = 0;
      for (const row of selected) {
        await tx.searchResult.create({
          data: { searchId, businessId: row.businessId, score: row.score, position: position++ },
        });
      }
    });

    const amount = take * 5;
    await chargeCredits({
      orgId: org.id,
      userId: search.userId,
      operation: 'DISCOVERY',
      amount,
      referenceId: searchId,
      idempotencyKey: `search:${searchId}`,
      note: `${take} leads from "${search.prompt.slice(0, 80)}"`,
    });

    await prisma.search.update({
      where: { id: searchId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        resultCount: take,
        actualCredits: amount,
        providerSummary: json(outcomes.map((o) => ({ provider: o.provider, found: o.results.length, ms: o.ms, error: o.error ?? null }))),
        error: affordable < sorted.length ? `Only ${take} of ${sorted.length} matches were saved because the workspace ran out of credits.` : null,
      },
    });

    return { status: 'COMPLETED', resultCount: take, creditsCharged: amount, providerSummary: outcomes };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Search failed';
    await prisma.search.update({
      where: { id: searchId },
      data: { status: 'FAILED', error: message.slice(0, 1000), completedAt: new Date() },
    }).catch(() => undefined);
    throw error;
  }
}
