import { prisma, json } from './db.js';
import { latestAnalysis } from './businesses.js';
import { analyseWebsite } from './website.js';
import { chargeCredits, costOf } from './credits.js';
import { env } from './env.js';

const ROLE_WORDS = ['founder', 'co-founder', 'owner', 'director', 'managing director', 'ceo', 'cto', 'cmo', 'manager', 'partner', 'proprietor', 'head of', 'marketing head', 'sales head', 'chief'];

export type EnrichedContact = {
  id: string;
  name: string | null;
  role: string | null;
  email: string | null;
  emailStatus: string;
  phone: string | null;
  sourceUrl: string | null;
  source: string;
  confidence: number;
};

/**
 * Contact enrichment from publicly served business pages. Emails are only ever
 * taken from text that the site actually published; they are never constructed.
 * `emailStatus` stays SYNTAX_VALID until a verification provider confirms it -
 * no provider is configured by default, so nothing is labelled VERIFIED.
 */
export async function enrichBusiness(input: {
  orgId: string;
  userId?: string | null;
  businessId: string;
  level: 'STANDARD' | 'ADVANCED';
}): Promise<{ contacts: EnrichedContact[]; creditsCharged: number; limitation: string }> {
  const business = await prisma.business.findUnique({ where: { id: input.businessId } });
  if (!business) throw new Error('Business not found');
  if (!business.website) {
    throw new Error('This business has no website on record; there is no public page to extract contacts from.');
  }

  const charge = await chargeCredits({
    orgId: input.orgId,
    userId: input.userId,
    operation: input.level === 'ADVANCED' ? 'ENRICHMENT_ADVANCED' : 'ENRICHMENT_STANDARD',
    amount: costOf(input.level === 'ADVANCED' ? 'ENRICHMENT_ADVANCED' : 'ENRICHMENT_STANDARD'),
    referenceId: input.businessId,
    note: `${input.level} enrichment for ${business.name}`,
  });

  let analysis = await latestAnalysis(business.id);
  const stale = !analysis || Date.now() - analysis.createdAt.getTime() > 14 * 86_400_000;
  let emails: string[] = analysis ? JSON.parse(analysis.evidence ? '[]' : '[]') : [];
  let phones: string[] = [];
  let sourceUrl = analysis?.url ?? business.website;

  const fresh = await analyseWebsite(business.website, { deep: false });
  if (stale || fresh.emails.length > 0 || !analysis) {
    analysis = await prisma.websiteAnalysis.create({
      data: {
        businessId: business.id,
        url: fresh.url,
        reachable: fresh.reachable,
        https: fresh.https,
        httpStatus: fresh.httpStatus,
        responseMs: fresh.responseMs,
        title: fresh.title,
        mobileFriendly: fresh.mobileFriendly,
        technologies: json(fresh.technologies),
        seo: json(fresh.seo),
        issues: json(fresh.issues),
        evidence: json(fresh.evidence),
        qualityScore: fresh.qualityScore,
        robotsAllowed: fresh.robotsAllowed,
        error: fresh.error,
      },
    });
  }
  emails = fresh.emails;
  phones = fresh.phones;
  sourceUrl = fresh.finalUrl ?? fresh.url;

  const extraContacts: { name: string | null; role: string | null; email: string | null; phone: string | null; sourceUrl: string }[] = [];
  if (input.level === 'ADVANCED' && fresh.reachable) {
    const origin = new URL(sourceUrl).origin;
    for (const path of ['/contact', '/contact-us', '/about']) {
      try {
        const page = await fetch(`${origin}${path}`, {
          headers: { 'User-Agent': 'MantisGridBot/1.0 (contact enrichment)' },
          signal: AbortSignal.timeout(7000),
          redirect: 'follow',
        });
        if (!page.ok) continue;
        const html = (await page.text()).slice(0, 300_000);
        const pageUrl = page.url || `${origin}${path}`;
        const pageEmails = [...new Set((html.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? []).slice(0, 3))];
        const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        for (const email of pageEmails) {
          extraContacts.push({ name: null, role: null, email, phone: null, sourceUrl: pageUrl });
        }
        const sentences = text.split(/(?<=[.!?])\s+/).slice(0, 400);
        for (const sentence of sentences) {
          const lower = sentence.toLowerCase();
          const role = ROLE_WORDS.find((word) => lower.includes(word));
          if (!role) continue;
          const nameMatch = sentence.match(/\b([A-Z][a-z]{2,20})\s+([A-Z][a-z]{2,20})\b/);
          if (!nameMatch) continue;
          const emailInSentence = sentence.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/)?.[0] ?? null;
          extraContacts.push({
            name: `${nameMatch[1]} ${nameMatch[2]}`,
            role: role.replace(/\b\w/g, (c) => c.toUpperCase()),
            email: emailInSentence,
            phone: null,
            sourceUrl: pageUrl,
          });
          if (extraContacts.length >= 8) break;
        }
        if (extraContacts.length >= 8) break;
      } catch {
        // a missing contact page is not an error worth surfacing
      }
    }
  }

  const created: EnrichedContact[] = [];
  const existing = await prisma.contact.findMany({ where: { businessId: business.id } });

  const addContact = async (data: {
    name?: string | null;
    role?: string | null;
    email?: string | null;
    phone?: string | null;
    sourceUrl?: string | null;
    source: string;
    confidence: number;
  }) => {
    if (!data.email && !data.phone) return;
    const duplicate = existing.find(
      (c) =>
        (data.email && c.email === data.email) ||
        (!data.email && data.phone && c.phone === data.phone && c.name === (data.name ?? null)),
    );
    if (duplicate) return;
    const contact = await prisma.contact.create({
      data: {
        businessId: business.id,
        orgId: input.orgId,
        name: data.name ?? null,
        role: data.role ?? null,
        email: data.email ?? null,
        emailStatus: data.email ? 'SYNTAX_VALID' : 'UNVERIFIED',
        phone: data.phone ?? null,
        sourceUrl: data.sourceUrl ?? null,
        source: data.source,
        confidence: data.confidence,
        lastVerifiedAt: new Date(),
      },
    });
    existing.push(contact);
    created.push({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.email,
      emailStatus: contact.emailStatus,
      phone: contact.phone,
      sourceUrl: contact.sourceUrl,
      source: contact.source,
      confidence: contact.confidence,
    });
  };

  for (const email of emails.slice(0, 3)) {
    await addContact({ email, sourceUrl, source: 'website_html', confidence: 0.65 });
  }
  for (const phone of phones.slice(0, 2)) {
    await addContact({ phone, sourceUrl, source: 'website_html', confidence: 0.7 });
  }
  if (business.phone && emails.length === 0) {
    await addContact({ phone: business.phone, sourceUrl: business.website, source: 'listing', confidence: 0.6 });
  }
  for (const extra of extraContacts.slice(0, 6)) {
    await addContact({ ...extra, source: 'website_contact_page', confidence: extra.email ? 0.6 : 0.4 });
  }

  const freshAnalysis = await prisma.websiteAnalysis.findFirst({ where: { businessId: business.id }, orderBy: { createdAt: 'desc' } });
  if (freshAnalysis) {
    await prisma.business.update({
      where: { id: business.id },
      data: { lastVerifiedAt: new Date(), email: business.email ?? emails[0] ?? null, phone: business.phone ?? phones[0] ?? null },
    });
  }

  const limitation = env.resendApiKey
    ? 'Emails are syntax-checked only. Delivery verification requires a dedicated email-verification provider and is not enabled.'
    : 'No email verification provider is configured: addresses are syntax-checked against the published page, not mailbox-verified.';

  return { contacts: created, creditsCharged: Math.abs(charge.transaction.amount), limitation };
}
