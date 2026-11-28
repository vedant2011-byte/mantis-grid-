import { DEFAULT_WEIGHTS, type ScoringWeights, type SearchSpec } from './schemas.js';

export type ScoreInput = {
  business: {
    industry: string | null;
    category?: string | null;
    rating?: number | null;
    reviewCount?: number | null;
    website?: string | null;
    phone?: string | null;
    email?: string | null;
    lat?: number | null;
    lng?: number | null;
    lastVerifiedAt?: Date | null;
  };
  signals: { type: string; confidence: number; relevance: number }[];
  website?: { reachable: boolean; qualityScore: number; issues: string[] } | null;
  contacts: { email?: string | null; emailStatus?: string | null; phone?: string | null }[];
  spec?: SearchSpec | null;
  weights?: ScoringWeights;
};

export type ScoreBreakdown = {
  icp: number;
  signals: number;
  opportunity: number;
  contact: number;
  confidence: number;
};

export type ScoreResult = {
  score: number;
  category: 'HOT' | 'WARM' | 'COOL' | 'COLD';
  components: ScoreBreakdown;
  weighted: ScoreBreakdown;
  reasoning: string[];
  confidence: number;
};

const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n));

/** Signal weights express how directly each signal maps to a sellable gap. */
export const SIGNAL_STRENGTH: Record<string, number> = {
  NO_WEBSITE: 95,
  BROKEN_WEBSITE: 90,
  NO_ONLINE_BOOKING: 70,
  NO_ONLINE_ORDERING: 70,
  POOR_WEBSITE: 65,
  NOT_MOBILE_FRIENDLY: 60,
  NO_SSL: 55,
  NO_ANALYTICS: 50,
  NO_AD_PIXEL: 45,
  WEAK_SEO: 45,
  WEAK_SOCIAL: 40,
  RECENTLY_FUNDED: 75,
  HIRING: 60,
  EXPANDING: 55,
  NEW_BUSINESS: 50,
  LOW_REVIEW_VOLUME: 30,
};

export function scoreLead(input: ScoreInput): ScoreResult {
  const weights = input.weights ?? DEFAULT_WEIGHTS;
  const reasoning: string[] = [];

  // --- ICP fit -----------------------------------------------------------
  let icp = 55;
  if (input.spec) {
    const sameIndustry =
      input.business.industry?.toLowerCase() === input.spec.industry.toLowerCase() ||
      input.spec.keywords.some((k) => input.business.industry?.toLowerCase().includes(k.toLowerCase()) || input.business.category?.toLowerCase().includes(k.toLowerCase()));
    icp = sameIndustry ? 90 : input.business.industry ? 55 : 40;
    if (sameIndustry) reasoning.push(`Industry matches the requested ICP (${input.spec.industry}).`);
    if (input.spec.minRating && (input.business.rating ?? 0) >= input.spec.minRating) {
      icp += 5;
      reasoning.push(`Rating ${input.business.rating} meets the requested ${input.spec.minRating}+.`);
    }
    if (input.spec.minReviews && (input.business.reviewCount ?? 0) >= input.spec.minReviews) {
      icp += 5;
      reasoning.push(`Review volume ${input.business.reviewCount} clears the ${input.spec.minReviews} minimum.`);
    }
  } else if (input.business.industry) {
    icp = 65;
  }
  icp = clamp(icp);

  // --- Buying signals ----------------------------------------------------
  const signalScore =
    input.signals.length === 0
      ? 0
      : clamp(
          input.signals.reduce((sum, s) => {
            const strength = SIGNAL_STRENGTH[s.type] ?? 35;
            return sum + strength * (0.5 + 0.5 * s.confidence) * (0.5 + 0.5 * s.relevance);
          }, 0) / Math.max(1, Math.min(3, input.signals.length)),
        );
  if (input.signals.length > 0) {
    reasoning.push(`${input.signals.length} verified signal(s): ${input.signals.map((s) => s.type).join(', ')}.`);
  } else {
    reasoning.push('No buying signals were detected from observable evidence.');
  }

  // --- Opportunity (size of the gap) ------------------------------------
  let opportunity = 35;
  const issues = input.website?.issues ?? [];
  if (!input.business.website) {
    opportunity = 90;
    reasoning.push('No website is listed in any checked source - a full digital footprint gap.');
  } else if (input.website && !input.website.reachable) {
    opportunity = 85;
    reasoning.push('The listed website did not respond when fetched.');
  } else if (input.website) {
    opportunity = clamp(100 - input.website.qualityScore);
    reasoning.push(`Website quality score ${input.website.qualityScore}/100 across ${issues.length} detected issue(s).`);
  }

  // --- Contact availability ---------------------------------------------
  const hasEmail = input.contacts.some((c) => !!c.email);
  const verifiedEmail = input.contacts.some((c) => c.emailStatus === 'VERIFIED');
  const hasPhone = !!input.business.phone || input.contacts.some((c) => !!c.phone);
  let contact = 0;
  if (hasEmail) contact += verifiedEmail ? 65 : 45;
  if (hasPhone) contact += 30;
  if (input.contacts.length > 1) contact += 10;
  contact = clamp(contact);
  if (hasPhone) reasoning.push('A public business phone number is available.');

  // --- Data confidence ---------------------------------------------------
  const ageDays = input.business.lastVerifiedAt
    ? (Date.now() - new Date(input.business.lastVerifiedAt).getTime()) / 86_400_000
    : 365;
  const freshness = clamp(100 - ageDays * 0.4);
  const averageSignalConfidence =
    input.signals.length > 0 ? (input.signals.reduce((s, x) => s + x.confidence, 0) / input.signals.length) * 100 : 55;
  const confidence = clamp(freshness * 0.45 + averageSignalConfidence * 0.35 + (input.business.lat != null ? 20 : 5));

  const components: ScoreBreakdown = {
    icp: Math.round(icp),
    signals: Math.round(signalScore),
    opportunity: Math.round(opportunity),
    contact: Math.round(contact),
    confidence: Math.round(confidence),
  };

  const score = Math.round(
    components.icp * weights.icp +
      components.signals * weights.signals +
      components.opportunity * weights.opportunity +
      components.contact * weights.contact +
      components.confidence * weights.confidence,
  );

  const category: ScoreResult['category'] = score >= 75 ? 'HOT' : score >= 55 ? 'WARM' : score >= 35 ? 'COOL' : 'COLD';

  return {
    score,
    category,
    components,
    weighted: {
      icp: Math.round(components.icp * weights.icp),
      signals: Math.round(components.signals * weights.signals),
      opportunity: Math.round(components.opportunity * weights.opportunity),
      contact: Math.round(components.contact * weights.contact),
      confidence: Math.round(components.confidence * weights.confidence),
    },
    reasoning,
    confidence: Number((components.confidence / 100).toFixed(2)),
  };
}
