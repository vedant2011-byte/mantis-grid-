import { z } from 'zod';

export const ROLE_VALUES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;
export type Role = (typeof ROLE_VALUES)[number];

export const roleSchema = z.enum(ROLE_VALUES);

export const WEBSITE_STATUS = ['any', 'missing', 'present', 'broken', 'outdated'] as const;

export const buyingSignalTypeSchema = z.enum([
  'NO_WEBSITE',
  'BROKEN_WEBSITE',
  'POOR_WEBSITE',
  'NO_SSL',
  'NOT_MOBILE_FRIENDLY',
  'NO_ANALYTICS',
  'NO_AD_PIXEL',
  'NO_ONLINE_BOOKING',
  'NO_ONLINE_ORDERING',
  'WEAK_SEO',
  'WEAK_SOCIAL',
  'RECENTLY_FUNDED',
  'HIRING',
  'EXPANDING',
  'NEW_BUSINESS',
  'LOW_REVIEW_VOLUME',
]);

export type BuyingSignalType = z.infer<typeof buyingSignalTypeSchema>;

export const searchSpecSchema = z.object({
  industry: z.string().min(1).max(120),
  keywords: z.array(z.string().max(80)).max(15).default([]),
  location: z.object({
    city: z.string().max(120).nullable().default(null),
    state: z.string().max(120).nullable().default(null),
    country: z.string().max(120).nullable().default('India'),
    radiusKm: z.number().min(0.5).max(200).default(15),
    lat: z.number().min(-90).max(90).nullable().default(null),
    lng: z.number().min(-180).max(180).nullable().default(null),
  }),
  websiteStatus: z.enum(WEBSITE_STATUS).default('any'),
  minReviews: z.number().min(0).max(100000).default(0),
  maxReviews: z.number().min(0).max(100000).nullable().default(null),
  minRating: z.number().min(0).max(5).nullable().default(null),
  buyingSignals: z.array(buyingSignalTypeSchema).max(8).default([]),
  businessType: z.enum(['B2B', 'B2C', 'ANY']).default('ANY'),
  companySize: z.enum(['SOLO', 'SMALL', 'MEDIUM', 'LARGE', 'ANY']).default('ANY'),
  limit: z.number().int().min(1).max(500).default(50),
  language: z.string().max(20).default('en'),
  notes: z.string().max(1000).default(''),
  ambiguities: z.array(z.string().max(300)).max(6).default([]),
  confidence: z.number().min(0).max(1).default(0.6),
});

export type SearchSpec = z.infer<typeof searchSpecSchema>;

export const searchRequestSchema = z.object({
  prompt: z.string().min(3).max(2000),
  limitOverride: z.number().int().min(1).max(500).optional(),
  providerHints: z.array(z.string().max(40)).max(5).optional(),
});

export const scoringWeightsSchema = z
  .object({
    icp: z.number().min(0).max(1),
    signals: z.number().min(0).max(1),
    opportunity: z.number().min(0).max(1),
    contact: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
  })
  .refine(
    (w) => Math.abs(w.icp + w.signals + w.opportunity + w.contact + w.confidence - 1) < 0.001,
    { message: 'Scoring weights must sum to 1.000' },
  );

export type ScoringWeights = z.infer<typeof scoringWeightsSchema>;

export const DEFAULT_WEIGHTS: ScoringWeights = {
  icp: 0.25,
  signals: 0.2,
  opportunity: 0.2,
  contact: 0.2,
  confidence: 0.15,
};

export const authRegisterSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email().max(200),
  password: z
    .string()
    .min(10, 'Use at least 10 characters')
    .max(200)
    .regex(/[a-zA-Z]/, 'Include a letter')
    .regex(/[0-9]/, 'Include a number'),
  organizationName: z.string().min(2).max(80),
  inviteToken: z.string().max(200).optional(),
});

export const authLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});

export const contactSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  role: z.string().max(120).optional(),
  email: z.string().email().optional(),
  phone: z.string().max(40).optional(),
});

/** Manual contact on a business the workspace can see. At least one detail is required. */
export const contactInputSchema = contactSchema
  .extend({ businessId: z.string().min(1).max(60) })
  .refine((value) => Boolean(value.name || value.email || value.phone), {
    message: 'Add a name, an email or a phone number',
    path: ['name'],
  });

/** Partial edit of an existing contact. Empty strings clear a field. */
export const contactUpdateSchema = z.object({
  name: z.string().max(120).optional(),
  role: z.string().max(120).optional(),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  phone: z.string().max(40).optional(),
});

export const campaignCreateSchema = z.object({
  name: z.string().min(2).max(120),
  channel: z.enum(['EMAIL', 'WHATSAPP', 'LINKEDIN_MANUAL']),
  subject: z.string().max(200).default(''),
  body: z.string().min(10).max(20000),
  savedLeadIds: z.array(z.string().min(1)).min(1).max(500),
  scheduledAt: z.string().datetime().nullable().optional(),
});

export const campaignTestSchema = z.object({
  to: z.string().email(),
});

export const pipelineStageInputSchema = z.object({
  name: z.string().min(1).max(60),
  color: z.string().max(20).default('slate'),
});

export const savedLeadUpdateSchema = z.object({
  stageKey: z.string().max(60).optional(),
  ownerId: z.string().max(60).nullable().optional(),
  valueInPaise: z.number().int().min(0).max(10_000_000_000).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  notes: z.string().max(5000).optional(),
});

export const orgSettingsSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  scoringWeights: scoringWeightsSchema.optional(),
  icpDescription: z.string().max(2000).optional(),
  offerDescription: z.string().max(2000).optional(),
  defaultCountry: z.string().max(80).optional(),
});

export const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']),
});

export const pitchRequestSchema = z.object({
  channel: z.enum(['EMAIL', 'WHATSAPP', 'LINKEDIN', 'CALL']).default('EMAIL'),
  tone: z.enum(['SHORT', 'PROFESSIONAL', 'PERSONALIZED', 'FOLLOW_UP']).default('PROFESSIONAL'),
  savedLeadId: z.string().max(60).optional(),
  businessId: z.string().max(60).optional(),
  extraContext: z.string().max(2000).optional(),
});

export const PLANS = [
  {
    slug: 'free',
    name: 'Free',
    priceInPaise: 0,
    credits: 500,
    sortOrder: 0,
    features: ['500 credits once', 'Unlimited re-search of scanned areas', '5 new-area searches / day', 'CSV export', 'Campaign builder'],
  },
  {
    slug: 'starter',
    name: 'Starter',
    priceInPaise: 199900,
    credits: 2000,
    sortOrder: 1,
    features: ['2,000 credits', 'Unlimited scanned-area search', 'Credits never expire', 'CSV + XLSX export'],
  },
  {
    slug: 'growth',
    name: 'Growth',
    priceInPaise: 349900,
    credits: 4000,
    sortOrder: 2,
    features: ['4,000 credits', 'Team seats', 'Advanced enrichment', 'Priority queue'],
  },
  {
    slug: 'business',
    name: 'Business',
    priceInPaise: 749900,
    credits: 10000,
    sortOrder: 3,
    features: ['10,000 credits', 'Advanced enrichment', 'Priority support', 'Custom scoring weights'],
  },
] as const;

export const CREDIT_COSTS = {
  DISCOVERY_PER_LEAD: 5,
  ENRICHMENT_STANDARD: 8,
  ENRICHMENT_ADVANCED: 20,
  WEBSITE_ANALYSIS: 3,
  EMAIL_VERIFICATION: 2,
  AI_OPERATION: 1,
} as const;

export type CreditOperation = keyof typeof CREDIT_COSTS;
