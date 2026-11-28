import { prisma, parseJson } from './db.js';
import { env } from './env.js';
import { generateJson } from './ai.js';
import { latestAnalysis } from './businesses.js';
import { chargeCredits, costOf } from './credits.js';

export type PitchChannel = 'EMAIL' | 'WHATSAPP' | 'LINKEDIN' | 'CALL';
export type PitchTone = 'SHORT' | 'PROFESSIONAL' | 'PERSONALIZED' | 'FOLLOW_UP';

export type Pitch = {
  subject: string;
  body: string;
  followUp: string;
  callScript: string;
  evidenceUsed: string[];
  provider: 'gemini' | 'template';
  limitation: string | null;
};

/**
 * Generates grounded sales copy. Every claim in the output must map to a fact
 * fetched from our own records; the model is instructed accordingly and the
 * template fallback only ever states recorded observations.
 */
export async function generatePitch(input: {
  orgId: string;
  businessId: string;
  channel: PitchChannel;
  tone: PitchTone;
  extraContext?: string;
  userId?: string | null;
  charge?: boolean;
}): Promise<Pitch> {
  const [business, org, signals, analysis, score, contacts] = await Promise.all([
    prisma.business.findUnique({ where: { id: input.businessId } }),
    prisma.organization.findUnique({ where: { id: input.orgId } }),
    prisma.businessSignal.findMany({ where: { businessId: input.businessId } }),
    latestAnalysis(input.businessId),
    prisma.leadScore.findFirst({ where: { businessId: input.businessId }, orderBy: { createdAt: 'desc' } }),
    prisma.contact.findMany({ where: { businessId: input.businessId }, take: 3 }),
  ]);
  if (!business || !org) throw new Error('Business or workspace not found');

  const facts = {
    business: {
      name: business.name,
      industry: business.industry,
      category: business.category,
      city: business.city,
      state: business.state,
      website: business.website,
      rating: business.rating,
      reviewCount: business.reviewCount,
    },
    signals: signals.map((s) => ({ type: s.type, description: s.description, confidence: s.confidence, sourceUrl: s.sourceUrl })),
    website: analysis
      ? {
          reachable: analysis.reachable,
          qualityScore: analysis.qualityScore,
          issues: parseJson<{ code: string; detail: string }[]>(analysis.issues, []),
          technologies: parseJson<string[]>(analysis.technologies, []),
          checkedAt: analysis.createdAt.toISOString(),
        }
      : null,
    score: score ? { value: score.score, category: score.category } : null,
    decisionMakers: contacts.filter((c) => c.name).map((c) => ({ name: c.name, role: c.role })),
    seller: { company: org.name, offer: org.offerDescription, icp: org.icpDescription },
    extraContext: input.extraContext ?? '',
  };

  const evidenceUsed = [
    ...signals.map((s) => s.description),
    ...(analysis ? analysis.evidence ? parseJson<{ observation: string }[]>(analysis.evidence as string, []).map((e) => e.observation) : [] : []),
  ].slice(0, 6);

  let pitch: Pitch | null = null;
  if (env.geminiApiKey) {
    const result = await generateJson<{ subject: string; body: string; followUp: string; callScript: string }>({
      system:
        'You write B2B outreach for the seller described in the data. Rules: use ONLY the supplied facts. Never invent a relationship, a personal detail, a metric, an award or a problem that is not in the facts. If a website check was not performed, do not claim anything about their website. Keep email under 140 words, WhatsApp under 60 words, LinkedIn under 80 words. Write plainly, no hype, no em dashes, no emoji.',
      prompt: `Channel: ${input.channel}\nTone: ${input.tone}\nFACTS: ${JSON.stringify(facts)}`,
      schemaHint: '{"subject": string, "body": string, "followUp": string, "callScript": string}',
      temperature: 0.4,
    });
    const data = result.data;
    if (data?.body) {
      pitch = {
        subject: data.subject || `${business.name} - a quick observation`,
        body: data.body,
        followUp: data.followUp ?? '',
        callScript: data.callScript ?? '',
        evidenceUsed,
        provider: 'gemini',
        limitation: null,
      };
      if (input.charge !== false) {
        await chargeCredits({
          orgId: input.orgId,
          userId: input.userId,
          operation: 'AI_OPERATION',
          amount: costOf('AI_OPERATION'),
          referenceId: business.id,
          note: 'AI pitch generation',
        }).catch(() => undefined);
      }
    }
  }

  if (!pitch) pitch = templatePitch({ facts, channel: input.channel, tone: input.tone, evidenceUsed });

  await prisma.notification.create({
    data: {
      orgId: input.orgId,
      userId: input.userId ?? null,
      type: 'PITCH_GENERATED',
      title: `Pitch ready for ${business.name}`,
      body: `${input.channel} · ${input.tone}`,
    },
  });

  return pitch;
}

function templatePitch(input: {
  facts: {
    business: { name: string; industry: string | null; category: string | null; city: string | null; website: string | null; rating: number | null; reviewCount: number | null };
    signals: { description: string; type: string }[];
    website: { reachable: boolean; qualityScore: number; issues: { detail: string }[]; checkedAt: string } | null;
    seller: { company: string; offer: string; icp: string };
    decisionMakers: { name: string | null; role: string | null }[];
    score: { value: number; category: string } | null;
    extraContext: string;
  };
  channel: PitchChannel;
  tone: PitchTone;
  evidenceUsed: string[];
}): Pitch {
  const { business, signals, website, seller, decisionMakers } = input.facts;
  const where = business.city ? ` in ${business.city}` : '';
  const offer = seller.offer?.trim() || 'help local businesses get more from their online presence';
  const greetingName = decisionMakers[0]?.name ? decisionMakers[0].name.split(' ')[0] : null;
  const topSignal = signals[0]?.description ?? null;
  const observation = topSignal
    ? topSignal
    : website
      ? `our check of ${business.website} on ${website.checkedAt.slice(0, 10)} recorded a website quality score of ${website.qualityScore}/100`
      : null;
  const evidenceUsed = observation ? [observation] : [];

  const subject =
    input.channel === 'EMAIL'
      ? `${business.name}${where ? ` - ${business.city}` : ''}: one observation`
      : `${business.name} outreach`;

  const bodyParts: string[] = [];
  bodyParts.push(greetingName ? `Hi ${greetingName},` : 'Hi,');
  bodyParts.push(
    `I'm with ${seller.company}. We ${offer.replace(/^we\s+/i, '')}.`,
  );
  if (observation) {
    bodyParts.push(`While reviewing ${business.industry ?? 'businesses'}${where}, I noted: ${observation}`);
  } else {
    bodyParts.push(`I came across ${business.name}${where} while mapping ${business.industry ?? 'businesses'} in the area.`);
  }
  bodyParts.push(
    input.tone === 'SHORT'
      ? 'Worth a 10 minute call this week?'
      : `If it is useful, I can send a short, specific outline of what we would change first. Would a 15 minute call this week work?`,
  );
  bodyParts.push(`- ${seller.company}`);

  let body = bodyParts.join('\n\n');
  if (input.channel === 'WHATSAPP') {
    body = [
      `Hi${greetingName ? ` ${greetingName}` : ''}, ${seller.company} here.`,
      observation ? `I noticed: ${observation}` : `We work with ${business.industry ?? 'businesses'}${where}.`,
      'Open to a quick 10 minute call?',
    ].join(' ');
  }
  if (input.channel === 'LINKEDIN') {
    body = `${greetingName ? `Hi ${greetingName}, ` : 'Hi, '}${observation ? observation.charAt(0).toUpperCase() + observation.slice(1) + ' ' : ''}We ${offer.replace(/^we\s+/i, '')} for ${business.industry ?? 'businesses'}${where}. Happy to share what we would change first if useful.`;
  }

  const callScript = [
    `Opener: "Hi, this is a call from ${seller.company}. Is now a bad time?"`,
    `Reason: "We work with ${business.industry ?? 'businesses'}${where} and I had one specific note about ${business.name}."`,
    observation ? `Hook (recorded fact): "${observation}"` : 'Hook: confirm the business and ask how enquiries currently reach them.',
    'Discovery: "How are customers finding you today, and who handles that?"',
    'Ask: "Would a short call with the person who owns this be useful?"',
    'Never state a fact that is not in the hook above.',
  ].join('\n');

  const followUp = `Following up on my note about ${business.name}. ${observation ? `The observation stands: ${observation} ` : ''}If this is not a priority, tell me and I will close the loop.`;

  return {
    subject,
    body: input.channel === 'CALL' ? callScript : body,
    followUp,
    callScript,
    evidenceUsed,
    provider: 'template',
    limitation: env.geminiApiKey
      ? null
      : 'Generated by the deterministic template (no AI key configured). Only recorded observations are used.',
  };
}
