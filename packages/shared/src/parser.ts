import { searchSpecSchema, type BuyingSignalType, type SearchSpec } from './schemas.js';

/**
 * Deterministic natural-language planner.
 *
 * This is not a language model: it is a rule-based extractor used when no AI
 * provider is configured (or as a validation fallback). It only asserts what
 * the user actually wrote; anything inferred is surfaced in `ambiguities`.
 */

type IndustryRule = { match: RegExp; industry: string; keywords: string[] };

const INDUSTRY_RULES: IndustryRule[] = [
  { match: /\brestaurants?\b|\bcafes?\b|\bdhaba\b|\beater(y|ies)\b|\bfood joints?\b/i, industry: 'Restaurants', keywords: ['restaurant', 'cafe'] },
  { match: /\bdental\b|\bdentist/i, industry: 'Dental Clinics', keywords: ['dentist', 'dental clinic'] },
  { match: /\bclinics?\b|\bhospitals?\b|\bdoctors?\b|\bhealthcare\b|\bphysiotherap/i, industry: 'Healthcare', keywords: ['clinic', 'doctor'] },
  { match: /\bgyms?\b|\bfitness\b|\byoga\b|\bpilates\b/i, industry: 'Fitness', keywords: ['gym', 'fitness centre'] },
  { match: /\bhotels?\b|\bresorts?\b|\bguest ?houses?\b|\bhomestay/i, industry: 'Hotels', keywords: ['hotel', 'resort'] },
  { match: /\bsalons?\b|\bspa\b|\bbeauty\b|\bbarber/i, industry: 'Beauty & Wellness', keywords: ['salon', 'spa'] },
  { match: /\bmanufactur/i, industry: 'Manufacturing', keywords: ['manufacturer', 'factory'] },
  { match: /\bsaas\b|\bsoftware (companies|company|firms?)\b|\bit (companies|services)\b|\btech(nology)? (startups?|companies)\b/i, industry: 'Software & IT', keywords: ['software company', 'saas'] },
  { match: /\bconstruct/i, industry: 'Construction', keywords: ['construction company'] },
  { match: /\breal ?estate\b|\bproperty\b|\bbuilder/i, industry: 'Real Estate', keywords: ['real estate', 'property dealer'] },
  { match: /\bbaker(y|ies)\b|\bcake\b|\bpatisserie/i, industry: 'Bakeries', keywords: ['bakery'] },
  { match: /\bretail\b|\bshops?\b|\bstore(s)?\b|\bboutique/i, industry: 'Retail', keywords: ['retail store', 'shop'] },
  { match: /\blaw (firms?|yers?)\b|\badvocates?\b|\blegal\b/i, industry: 'Legal Services', keywords: ['law firm', 'advocate'] },
  { match: /\baccountants?\b|\bca firms?\b|\bchartered/i, industry: 'Accounting', keywords: ['chartered accountant', 'accounting firm'] },
  { match: /\btravel\b|\btour (operators?|agenc)/i, industry: 'Travel', keywords: ['travel agency'] },
  { match: /\beducation\b|\bschools?\b|\bcolleges?\b|\bcoaching\b|\btuition/i, industry: 'Education', keywords: ['school', 'coaching centre'] },
  { match: /\blogistics\b|\btransport/i, industry: 'Logistics', keywords: ['logistics company', 'transporter'] },
  { match: /\bautomobile\b|\bcar (dealers?|repairs?|service)\b|\bgarage\b/i, industry: 'Automotive', keywords: ['car dealer', 'garage'] },
  { match: /\binterior/i, industry: 'Interior Design', keywords: ['interior designer'] },
  { match: /\bphotograph/i, industry: 'Photography', keywords: ['photographer'] },
];

const CITY_HINTS: Record<string, { city: string; state: string; country: string; lat: number; lng: number }> = {
  pune: { city: 'Pune', state: 'Maharashtra', country: 'India', lat: 18.5204, lng: 73.8567 },
  mumbai: { city: 'Mumbai', state: 'Maharashtra', country: 'India', lat: 19.076, lng: 72.8777 },
  delhi: { city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6139, lng: 77.209 },
  'new delhi': { city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6139, lng: 77.209 },
  gurugram: { city: 'Gurugram', state: 'Haryana', country: 'India', lat: 28.4595, lng: 77.0266 },
  gurgaon: { city: 'Gurugram', state: 'Haryana', country: 'India', lat: 28.4595, lng: 77.0266 },
  noida: { city: 'Noida', state: 'Uttar Pradesh', country: 'India', lat: 28.5355, lng: 77.391 },
  bengaluru: { city: 'Bengaluru', state: 'Karnataka', country: 'India', lat: 12.9716, lng: 77.5946 },
  bangalore: { city: 'Bengaluru', state: 'Karnataka', country: 'India', lat: 12.9716, lng: 77.5946 },
  hyderabad: { city: 'Hyderabad', state: 'Telangana', country: 'India', lat: 17.385, lng: 78.4867 },
  chennai: { city: 'Chennai', state: 'Tamil Nadu', country: 'India', lat: 13.0827, lng: 80.2707 },
  kolkata: { city: 'Kolkata', state: 'West Bengal', country: 'India', lat: 22.5726, lng: 88.3639 },
  ahmedabad: { city: 'Ahmedabad', state: 'Gujarat', country: 'India', lat: 23.0225, lng: 72.5714 },
  surat: { city: 'Surat', state: 'Gujarat', country: 'India', lat: 21.1702, lng: 72.8311 },
  jaipur: { city: 'Jaipur', state: 'Rajasthan', country: 'India', lat: 26.9124, lng: 75.7873 },
  lucknow: { city: 'Lucknow', state: 'Uttar Pradesh', country: 'India', lat: 26.8467, lng: 80.9462 },
  indore: { city: 'Indore', state: 'Madhya Pradesh', country: 'India', lat: 22.7196, lng: 75.8577 },
  ludhiana: { city: 'Ludhiana', state: 'Punjab', country: 'India', lat: 30.901, lng: 75.8573 },
  chandigarh: { city: 'Chandigarh', state: 'Chandigarh', country: 'India', lat: 30.7333, lng: 76.7794 },
  kochi: { city: 'Kochi', state: 'Kerala', country: 'India', lat: 9.9312, lng: 76.2673 },
  nagpur: { city: 'Nagpur', state: 'Maharashtra', country: 'India', lat: 21.1458, lng: 79.0882 },
  nashik: { city: 'Nashik', state: 'Maharashtra', country: 'India', lat: 19.9975, lng: 73.7898 },
  thane: { city: 'Thane', state: 'Maharashtra', country: 'India', lat: 19.2183, lng: 72.9781 },
  london: { city: 'London', state: 'England', country: 'United Kingdom', lat: 51.5074, lng: -0.1278 },
  leeds: { city: 'Leeds', state: 'England', country: 'United Kingdom', lat: 53.8008, lng: -1.5491 },
  dubai: { city: 'Dubai', state: 'Dubai', country: 'United Arab Emirates', lat: 25.2048, lng: 55.2708 },
  singapore: { city: 'Singapore', state: 'Singapore', country: 'Singapore', lat: 1.3521, lng: 103.8198 },
  'new york': { city: 'New York', state: 'New York', country: 'United States', lat: 40.7128, lng: -74.006 },
  austin: { city: 'Austin', state: 'Texas', country: 'United States', lat: 30.2672, lng: -97.7431 },
  toronto: { city: 'Toronto', state: 'Ontario', country: 'Canada', lat: 43.6532, lng: -79.3832 },
};

const STATE_HINTS = ['maharashtra', 'karnataka', 'gujarat', 'delhi', 'tamil nadu', 'telangana', 'kerala', 'punjab', 'rajasthan', 'uttar pradesh', 'west bengal', 'haryana'];

function detectIndustry(prompt: string): { industry: string; keywords: string[]; matched: boolean } {
  for (const rule of INDUSTRY_RULES) {
    if (rule.match.test(prompt)) return { industry: rule.industry, keywords: rule.keywords, matched: true };
  }
  return { industry: 'General Business', keywords: [], matched: false };
}

function detectLocation(prompt: string) {
  const lower = prompt.toLowerCase();
  for (const [key, value] of Object.entries(CITY_HINTS)) {
    if (new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower)) {
      return { city: value.city, state: value.state, country: value.country, lat: value.lat, lng: value.lng };
    }
  }
  const inMatch = prompt.match(/\bin\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/);
  if (inMatch?.[1]) {
    return { city: inMatch[1].trim(), state: null, country: 'India', lat: null, lng: null };
  }
  for (const state of STATE_HINTS) {
    if (lower.includes(state)) {
      return { city: null, state: state.replace(/\b\w/g, (c) => c.toUpperCase()), country: 'India', lat: null, lng: null };
    }
  }
  return { city: null, state: null, country: 'India', lat: null, lng: null };
}

function detectNumbers(prompt: string) {
  const limit = prompt.match(/\b(?:find|get|show|give(?: me)?)\s+(\d{1,3})\b/i) ?? prompt.match(/\b(\d{1,3})\s+(?:leads?|businesses|companies|results?)\b/i);
  const reviews = prompt.match(/\b(?:more than|over|above|at least|minimum|min\.?)\s+(\d{1,5})\s*(?:\+\s*)?reviews?\b/i);
  const radius = prompt.match(/\bwithin\s+(\d{1,3})\s*(?:km|kilometers?|kms)\b/i);
  const rating = prompt.match(/\b(?:rating|rated)\s*(?:above|over|of|at least)?\s*([0-5](?:\.\d)?)\b/i);
  return {
    limit: limit?.[1] ? Math.min(500, Math.max(1, Number(limit[1]))) : 50,
    minReviews: reviews?.[1] ? Number(reviews[1]) : 0,
    radiusKm: radius?.[1] ? Math.min(200, Math.max(0.5, Number(radius[1]))) : 15,
    minRating: rating?.[1] ? Number(rating[1]) : null,
  };
}

export type ParseResult = {
  spec: SearchSpec;
  source: 'heuristic' | 'ai';
  warnings: string[];
};

export function parseSearchPrompt(prompt: string): ParseResult {
  const industry = detectIndustry(prompt);
  const location = detectLocation(prompt);
  const numbers = detectNumbers(prompt);
  const lower = prompt.toLowerCase();
  const ambiguities: string[] = [];
  const signals: BuyingSignalType[] = [];
  let websiteStatus: SearchSpec['websiteStatus'] = 'any';

  if (/\b(no|without|missing|lack(?:s|ing)?)\s+(?:a\s+)?(?:proper\s+|professional\s+|own\s+)?website/i.test(prompt)) {
    websiteStatus = 'missing';
    signals.push('NO_WEBSITE');
  } else if (/\b(outdated|old|poor|weak|bad)\s+websites?/i.test(prompt)) {
    websiteStatus = 'outdated';
    signals.push('POOR_WEBSITE');
  } else if (/\b(broken|dead)\s+websites?/i.test(prompt)) {
    websiteStatus = 'broken';
    signals.push('BROKEN_WEBSITE');
  } else if (/\bwith\s+(?:a\s+)?websites?\b|\bhas\s+(?:a\s+)?website\b/i.test(prompt)) {
    websiteStatus = 'present';
  }

  if (/\b(no|without|missing)\s+(?:online\s+)?booking\b/i.test(prompt)) signals.push('NO_ONLINE_BOOKING');
  if (/\b(no|without|missing)\s+(?:online\s+)?order(?:ing)?\b/i.test(prompt)) signals.push('NO_ONLINE_ORDERING');
  if (/\bno\s+(?:meta\s+)?pixel\b|\bno\s+ad\s*(?:pixel|tracking)\b/i.test(prompt)) signals.push('NO_AD_PIXEL');
  if (/\bno\s+analytics\b/i.test(prompt)) signals.push('NO_ANALYTICS');
  if (/\bpoor\s+(?:seo|search visibility)\b/i.test(prompt)) signals.push('WEAK_SEO');
  if (/\b(hiring|recruit(?:ing|ment)?|job openings?)\b/i.test(prompt)) signals.push('HIRING');
  if (/\b(funded|funding|raised|series [a-c])\b/i.test(prompt)) signals.push('RECENTLY_FUNDED');
  if (/\b(expanding|new branch|opening)\b/i.test(prompt)) signals.push('EXPANDING');

  let businessType: SearchSpec['businessType'] = 'ANY';
  if (/\bb2b\b|\bcompanies\b|\bsaas\b|\bmanufactur|\bwholesale\b/i.test(lower)) businessType = 'B2B';
  if (/\bb2c\b|\bconsumers?\b|\bcustomers?\b/i.test(lower)) businessType = 'B2C';

  let companySize: SearchSpec['companySize'] = 'ANY';
  if (/\bstartups?\b|\bsmall\b|\bsolo\b|\bfreelanc/i.test(lower)) companySize = 'SMALL';
  if (/\benterprise\b|\blarge\b|\bmid-?market\b/i.test(lower)) companySize = 'LARGE';

  if (!industry.matched) ambiguities.push('Industry not recognised from the brief - confirm the business category.');
  if (!location.city && !location.state) ambiguities.push('No city or state detected - add a location to search a real area.');

  const spec = searchSpecSchema.parse({
    industry: industry.industry,
    keywords: industry.keywords,
    location: {
      city: location.city,
      state: location.state,
      country: location.country,
      radiusKm: numbers.radiusKm,
      lat: location.lat,
      lng: location.lng,
    },
    websiteStatus,
    minReviews: numbers.minReviews,
    maxReviews: null,
    minRating: numbers.minRating,
    buyingSignals: [...new Set(signals)],
    businessType,
    companySize,
    limit: numbers.limit,
    language: 'en',
    notes: '',
    ambiguities: ambiguities.slice(0, 4),
    confidence: Math.min(0.95, 0.45 + (industry.matched ? 0.25 : 0) + (location.city ? 0.2 : 0) + (numbers.limit !== 50 ? 0.05 : 0)),
  });

  return { spec, source: 'heuristic', warnings: ambiguities };
}

/** Deterministic shortlist of provider queries derived from a validated spec. */
export function buildSearchPlan(spec: SearchSpec) {
  const base = spec.keywords.length > 0 ? spec.keywords : [spec.industry];
  const queries = [...new Set(base)].slice(0, 3).map((term) => ({
    term,
    location: spec.location.city ?? spec.location.state ?? spec.location.country ?? 'India',
    radiusKm: spec.location.radiusKm,
    limit: Math.max(5, Math.ceil(spec.limit / Math.max(1, base.slice(0, 3).length)) + 5),
  }));
  return {
    queries,
    filters: {
      websiteStatus: spec.websiteStatus,
      minReviews: spec.minReviews,
      minRating: spec.minRating,
      signals: spec.buyingSignals,
    },
    estimatedCandidates: queries.reduce((sum, q) => sum + q.limit, 0),
    estimatedCredits: spec.limit * 5,
    strategy: [
      'Resolve the area through a geocoder and expand the category into provider queries.',
      'Run live discovery providers with fallback and per-provider rate limiting.',
      'Normalise and de-duplicate candidates on domain, phone and fuzzy name+address.',
      'Fetch each unique website once and derive signals from the HTML that was actually served.',
      'Score survivors, then spend credits only on requests that produced usable records.',
    ],
  };
}
