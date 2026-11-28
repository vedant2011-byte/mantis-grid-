import type { WebsiteAnalysisResult } from './website.js';

export type DetectedSignal = {
  type: string;
  description: string;
  evidence: Record<string, unknown>;
  sourceUrl: string | null;
  confidence: number;
  relevance: number;
  expiresAt: Date | null;
};

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

/**
 * Rule-based signal detection. Every signal must be traceable to an observation
 * that was actually made; nothing here guesses.
 */
export function detectSignalsFromAnalysis(
  analysis: WebsiteAnalysisResult,
  business: { name: string; website?: string | null; rating?: number | null; reviewCount?: number | null },
): DetectedSignal[] {
  const signals: DetectedSignal[] = [];
  const source = analysis.finalUrl ?? analysis.url;
  const codes = new Set(analysis.issues.map((i) => i.code));

  if (analysis.reachable && codes.has('NO_ANALYTICS')) {
    signals.push({
      type: 'NO_ANALYTICS',
      description: 'No analytics or tag manager script was present in the served HTML.',
      evidence: { issue: 'NO_ANALYTICS', httpStatus: analysis.httpStatus, checkedUrl: source },
      sourceUrl: source,
      confidence: 0.85,
      relevance: 0.6,
      expiresAt: days(30),
    });
  }
  if (analysis.reachable && codes.has('NO_TRACKING_PIXEL')) {
    signals.push({
      type: 'NO_AD_PIXEL',
      description: 'No advertising conversion pixel was found on the page.',
      evidence: { issue: 'NO_TRACKING_PIXEL', checkedUrl: source },
      sourceUrl: source,
      confidence: 0.8,
      relevance: 0.55,
      expiresAt: days(30),
    });
  }
  if (analysis.reachable && codes.has('NO_BOOKING_FLOW')) {
    signals.push({
      type: 'NO_ONLINE_BOOKING',
      description: 'No booking, reservation or appointment link was detected on the homepage.',
      evidence: { issue: 'NO_BOOKING_FLOW', checkedUrl: source },
      sourceUrl: source,
      confidence: 0.65,
      relevance: 0.7,
      expiresAt: days(21),
    });
  }
  if (analysis.reachable && codes.has('NO_ONLINE_ORDERING')) {
    signals.push({
      type: 'NO_ONLINE_ORDERING',
      description: 'No online ordering or checkout link was detected on the homepage.',
      evidence: { issue: 'NO_ONLINE_ORDERING', checkedUrl: source },
      sourceUrl: source,
      confidence: 0.6,
      relevance: 0.6,
      expiresAt: days(21),
    });
  }
  if (analysis.reachable && codes.has('NOT_MOBILE_FRIENDLY')) {
    signals.push({
      type: 'NOT_MOBILE_FRIENDLY',
      description: 'The homepage has no responsive viewport meta tag.',
      evidence: { issue: 'NOT_MOBILE_FRIENDLY', checkedUrl: source },
      sourceUrl: source,
      confidence: 0.9,
      relevance: 0.7,
      expiresAt: days(45),
    });
  }
  if (analysis.reachable && codes.has('NO_HTTPS')) {
    signals.push({
      type: 'NO_SSL',
      description: 'The website is served over plain HTTP without TLS.',
      evidence: { issue: 'NO_HTTPS', checkedUrl: source },
      sourceUrl: source,
      confidence: 0.95,
      relevance: 0.6,
      expiresAt: days(45),
    });
  }
  if (analysis.reachable && (codes.has('OUTDATED_MARKUP') || analysis.qualityScore < 55)) {
    signals.push({
      type: 'POOR_WEBSITE',
      description: `Website quality scored ${analysis.qualityScore}/100 with ${analysis.issues.length} detected issue(s).`,
      evidence: { qualityScore: analysis.qualityScore, issues: analysis.issues.map((i) => i.code), checkedUrl: source },
      sourceUrl: source,
      confidence: 0.8,
      relevance: 0.75,
      expiresAt: days(30),
    });
  }
  if (analysis.issues.some((i) => i.code === 'BROKEN_LINKS' || i.code === 'UNREACHABLE')) {
    signals.push({
      type: 'BROKEN_WEBSITE',
      description: analysis.issues.find((i) => i.code === 'UNREACHABLE')
        ? 'The listed website did not respond to an HTTP request.'
        : 'Sampled internal links on the website returned errors.',
      evidence: { issues: analysis.issues.map((i) => i.code), httpStatus: analysis.httpStatus },
      sourceUrl: source,
      confidence: 0.9,
      relevance: 0.85,
      expiresAt: days(14),
    });
  }
  if (analysis.technologies.includes('Legacy HTML')) {
    signals.push({
      type: 'WEAK_SEO',
      description: 'Deprecated HTML markup was found, which usually correlates with weak technical SEO.',
      evidence: { technologies: analysis.technologies, seo: analysis.seo },
      sourceUrl: source,
      confidence: 0.55,
      relevance: 0.4,
      expiresAt: days(60),
    });
  }
  if (analysis.reachable && analysis.socialLinks.length === 0) {
    signals.push({
      type: 'WEAK_SOCIAL',
      description: 'No social profile links were found on the homepage.',
      evidence: { checkedUrl: source },
      sourceUrl: source,
      confidence: 0.55,
      relevance: 0.35,
      expiresAt: days(30),
    });
  }
  if ((business.reviewCount ?? 0) > 0 && (business.reviewCount ?? 0) < 10) {
    signals.push({
      type: 'LOW_REVIEW_VOLUME',
      description: `Only ${business.reviewCount} reviews are recorded in the checked listing.`,
      evidence: { reviewCount: business.reviewCount, provider: 'listing' },
      sourceUrl: null,
      confidence: 0.7,
      relevance: 0.3,
      expiresAt: days(30),
    });
  }
  return signals;
}

/** A missing website can only be claimed relative to the sources that were checked. */
export function missingWebsiteSignal(sourceLabel: string, checkedAt = new Date()): DetectedSignal {
  return {
    type: 'NO_WEBSITE',
    description: `No website is recorded in the ${sourceLabel} listing (checked ${checkedAt.toISOString().slice(0, 10)}). Other channels were not checked.`,
    evidence: { provider: sourceLabel, checkedAt: checkedAt.toISOString(), scope: 'listing field only' },
    sourceUrl: null,
    confidence: 0.6,
    relevance: 0.9,
    expiresAt: days(30),
  };
}
