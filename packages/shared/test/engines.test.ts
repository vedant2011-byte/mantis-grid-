import { describe, expect, it } from 'vitest';
import { parseSearchPrompt, buildSearchPlan } from '../src/parser.js';
import { scoreLead } from '../src/scoring.js';
import { compareCandidates, haversineKm, nameSimilarity, normaliseDomain, normaliseName, normalisePhone } from '../src/dedupe.js';
import { DEFAULT_WEIGHTS, searchSpecSchema } from '../src/schemas.js';

describe('parseSearchPrompt', () => {
  it('extracts industry, city and a missing-website filter', () => {
    const { spec, source } = parseSearchPrompt('dental clinics in Pune with no website');
    expect(source).toBe('heuristic');
    expect(spec.industry.toLowerCase()).toContain('dental');
    expect(spec.location.city).toBe('Pune');
    expect(spec.websiteStatus).toBe('missing');
    expect(spec.buyingSignals).toContain('NO_WEBSITE');
  });

  it('honours an explicit lead count and clamps it into the allowed range', () => {
    expect(parseSearchPrompt('cafes in Pune 25 leads').spec.limit).toBe(25);
    expect(parseSearchPrompt('cafes in Pune 900 leads').spec.limit).toBe(500);
  });

  it('always returns a spec that validates against the contract', () => {
    const { spec } = parseSearchPrompt('something vague');
    expect(() => searchSpecSchema.parse(spec)).not.toThrow();
  });

  it('flags ambiguity instead of inventing a city', () => {
    const { spec, warnings } = parseSearchPrompt('restaurants with no website');
    expect(spec.location.city).toBeNull();
    expect(Array.isArray(warnings)).toBe(true);
  });
});

describe('buildSearchPlan', () => {
  it('derives provider queries and an honest credit estimate', () => {
    const { spec } = parseSearchPrompt('cafes in Pune 10 leads');
    const plan = buildSearchPlan(spec);
    expect(plan.queries.length).toBeGreaterThan(0);
    expect(plan.queries.every((query) => query.location === 'Pune')).toBe(true);
    expect(plan.estimatedCredits).toBe(spec.limit * 5);
    expect(plan.strategy.length).toBeGreaterThan(2);
  });
});

describe('scoreLead', () => {
  const base = {
    business: { industry: 'Restaurants', city: 'Pune', website: null, rating: 4.2, reviewCount: 120 },
    signals: [] as { type: string; confidence: number; relevance: number }[],
    contacts: [] as { email?: string | null; emailStatus?: string | null }[],
  };

  it('stays inside 0-100 and explains itself', () => {
    const result = scoreLead({ ...base, signals: [{ type: 'NO_WEBSITE', confidence: 0.9, relevance: 0.9 }] });
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.reasoning.length).toBeGreaterThan(0);
    expect(result.components).toHaveProperty('icp');
  });

  it('scores a strong fit with verified contact data above a bare listing', () => {
    const bare = scoreLead(base);
    const strong = scoreLead({
      ...base,
      signals: [
        { type: 'NO_WEBSITE', confidence: 0.95, relevance: 0.95 },
        { type: 'NO_ONLINE_BOOKING', confidence: 0.8, relevance: 0.8 },
      ],
      website: { reachable: false, qualityScore: 12, issues: ['no https'] },
      contacts: [{ email: 'owner@example.com', emailStatus: 'VERIFIED' }],
    });
    expect(strong.score).toBeGreaterThan(bare.score);
  });

  it('returns a category consistent with the numeric score', () => {
    const result = scoreLead({ ...base, signals: [{ type: 'NO_WEBSITE', confidence: 1, relevance: 1 }] });
    if (result.score >= 75) expect(result.category).toBe('HOT');
    else if (result.score >= 55) expect(result.category).toBe('WARM');
    else if (result.score >= 35) expect(result.category).toBe('COOL');
    else expect(result.category).toBe('COLD');
  });

  it('accepts custom weights that still sum to one', () => {
    const result = scoreLead({ ...base, weights: DEFAULT_WEIGHTS });
    // Weighted components are rounded to whole points for display.
    expect(Math.abs(result.weighted.icp - result.components.icp * DEFAULT_WEIGHTS.icp)).toBeLessThanOrEqual(1);
    const weightedTotal = Object.values(result.weighted).reduce((sum, value) => sum + value, 0);
    expect(Math.abs(weightedTotal - result.score)).toBeLessThanOrEqual(2);
  });
});

describe('dedupe helpers', () => {
  it('normalises names, domains and phones', () => {
    expect(normaliseName('The  Kathi Kebab Co. Pvt Ltd')).toBe('kathi kebab');
    expect(normaliseDomain('https://www.Example.com/path?utm_source=x')).toBe('example.com');
    expect(normaliseDomain('https://facebook.com/example')).toBeNull();
    expect(normalisePhone('+91 98220 12345')).toBe('9822012345');
  });

  it('treats the same domain as a duplicate with high confidence', () => {
    const verdict = compareCandidates(
      { name: 'Kathi Kebab House', website: 'https://kathikebab.in', city: 'Pune' },
      { name: 'Kathi Kabab House', website: 'http://www.kathikebab.in/contact', city: 'Pune' },
    );
    expect(verdict.duplicate).toBe(true);
    expect(verdict.confidence).toBeGreaterThan(0.9);
  });

  it('keeps different businesses apart', () => {
    const verdict = compareCandidates(
      { name: 'Blue Tokai Coffee', website: 'https://bluetokai.com', city: 'Pune' },
      { name: 'German Bakery', website: 'https://germanbakery.in', city: 'Pune' },
    );
    expect(verdict.duplicate).toBe(false);
  });

  it('scores name similarity sensibly', () => {
    expect(nameSimilarity('German Bakery', 'German Bakery')).toBeGreaterThan(0.9);
    expect(nameSimilarity('German Bakery', 'Shisha Jazz Cafe')).toBeLessThan(0.5);
  });

  it('computes distance between real coordinates', () => {
    const km = haversineKm({ lat: 18.5204, lng: 73.8567 }, { lat: 19.076, lng: 72.8777 });
    expect(km).toBeGreaterThan(100);
    expect(km).toBeLessThan(160);
  });
});
