import { prisma, json } from './db.js';
import { pipelineStageFor, primaryContactFor } from './crm.js';

export const STAGE_ORDER = ['new', 'qualified', 'contacted', 'interested', 'meeting', 'proposal', 'won', 'lost'];

export function renderTemplate(template: string, variables: Record<string, string>): string {
  // Accept both {{business_name}} and {{businessName}} spellings.
  const snake = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, key: string) => {
    const value = variables[key] ?? variables[snake(key)];
    return value ?? '';
  });
}

export function campaignVariables(input: {
  businessName: string;
  city?: string | null;
  industry?: string | null;
  website?: string | null;
  contactName?: string | null;
  senderName: string;
  senderCompany: string;
}): Record<string, string> {
  const first = input.contactName?.split(' ')[0] ?? '';
  return {
    business_name: input.businessName,
    city: input.city ?? '',
    industry: input.industry ?? '',
    website: input.website ?? '',
    contact_name: input.contactName ?? '',
    first_name: first,
    sender_name: input.senderName,
    sender_company: input.senderCompany,
    unsubscribe_url: '',
  };
}

export async function createCampaign(input: {
  orgId: string;
  userId: string;
  name: string;
  channel: 'EMAIL' | 'WHATSAPP' | 'LINKEDIN_MANUAL';
  subject: string;
  body: string;
  savedLeadIds: string[];
  scheduledAt?: string | null;
}) {
  const leads = await prisma.savedLead.findMany({
    where: { orgId: input.orgId, id: { in: input.savedLeadIds } },
    include: { business: true },
  });
  if (leads.length === 0) {
    const invalid = new Error('None of those leads belong to this workspace') as Error & { statusCode: number; code: string };
    invalid.statusCode = 400;
    invalid.code = 'INVALID_LEADS';
    throw invalid;
  }

  const sender = await prisma.user.findUnique({ where: { id: input.userId } });
  const org = await prisma.organization.findUnique({ where: { id: input.orgId } });
  const campaign = await prisma.campaign.create({
    data: {
      orgId: input.orgId,
      name: input.name,
      channel: input.channel,
      subject: input.subject,
      body: input.body,
      // A campaign created with a future schedule is queued for the worker, not sent.
      status: input.scheduledAt ? 'SCHEDULED' : 'DRAFT',
      createdBy: input.userId,
      scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
      fromName: sender?.name,
      fromEmail: process.env.EMAIL_FROM ?? null,
    },
  });

  for (const lead of leads) {
    const contact = await primaryContactFor(lead.businessId, input.orgId);
    const email = contact?.email ?? lead.business.email ?? null;
    const phone = contact?.phone ?? lead.business.phone ?? null;
    const variables = campaignVariables({
      businessName: lead.business.name,
      city: lead.business.city,
      industry: lead.business.industry,
      website: lead.business.website,
      contactName: contact?.name ?? null,
      senderName: sender?.name ?? 'Team',
      senderCompany: org?.name ?? 'Our team',
    });
    const recipient = await prisma.campaignRecipient.create({
      data: {
        campaignId: campaign.id,
        savedLeadId: lead.id,
        contactId: contact?.id ?? null,
        email,
        phone,
        businessName: lead.business.name,
        status: 'QUEUED',
      },
    });
    const missingChannel = input.channel === 'EMAIL' ? !email : input.channel === 'WHATSAPP' ? !phone : false;
    await prisma.campaignMessage.create({
      data: {
        campaignId: campaign.id,
        recipientId: recipient.id,
        subject: renderTemplate(input.subject, variables),
        body: renderTemplate(input.body, variables),
        status: missingChannel ? 'SKIPPED' : 'QUEUED',
        error: missingChannel ? (input.channel === 'EMAIL' ? 'No email address on record' : 'No phone number on record') : null,
      },
    });
    if (missingChannel) {
      await prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'SKIPPED', error: 'No usable contact detail for this channel' },
      });
    }
  }

  return campaign;
}

export async function campaignStats(campaignId: string) {
  const recipients = await prisma.campaignRecipient.groupBy({
    by: ['status'],
    where: { campaignId },
    _count: { _all: true },
  });
  const counts = Object.fromEntries(recipients.map((r) => [r.status, r._count._all]));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return {
    total,
    queued: counts.QUEUED ?? 0,
    sent: counts.SENT ?? 0,
    delivered: counts.DELIVERED ?? 0,
    replied: counts.REPLIED ?? 0,
    bounced: counts.BOUNCED ?? 0,
    failed: counts.FAILED ?? 0,
    skipped: counts.SKIPPED ?? 0,
    unsubscribed: counts.UNSUBSCRIBED ?? 0,
  };
}

export { pipelineStageFor };
