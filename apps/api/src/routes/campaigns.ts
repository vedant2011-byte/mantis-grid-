import type { FastifyInstance } from 'fastify';
import { campaignCreateSchema } from '@grid/shared';
import {
  prisma,
  json,
  parseJson,
  createCampaign,
  campaignStats,
  enqueue,
  writeAudit,
  renderTemplate,
  campaignVariables,
  primaryContactFor,
  sendEmail,
} from '@grid/core';
import { ApiError, ok, parseBody, requireOrg } from '../http.js';

export async function campaignRoutes(app: FastifyInstance) {
  app.get('/api/campaigns', async (req, reply) => {
    const ctx = await requireOrg(req);
    const campaigns = await prisma.campaign.findMany({
      where: { orgId: ctx.orgId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { recipients: { select: { status: true } } },
    });
    return ok(reply, {
      campaigns: await Promise.all(
        campaigns.map(async (c) => ({
          id: c.id,
          name: c.name,
          channel: c.channel,
          status: c.status,
          subject: c.subject,
          scheduledAt: c.scheduledAt,
          createdAt: c.createdAt,
          startedAt: c.startedAt,
          completedAt: c.completedAt,
          stats: await campaignStats(c.id),
        })),
      ),
      emailConfigured: !!process.env.RESEND_API_KEY,
      whatsappConfigured: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
    });
  });

  app.post('/api/campaigns', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(campaignCreateSchema, req.body);
    const campaign = await createCampaign({
      orgId: ctx.orgId,
      userId: ctx.user.id,
      name: body.name,
      channel: body.channel,
      subject: body.subject,
      body: body.body,
      savedLeadIds: body.savedLeadIds,
      scheduledAt: body.scheduledAt ?? null,
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CAMPAIGN_CREATED', entity: 'campaign', entityId: campaign.id });
    return ok(reply, { id: campaign.id, stats: await campaignStats(campaign.id) }, 201);
  });

  app.get('/api/campaigns/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({
      where: { id, orgId: ctx.orgId },
      include: {
        recipients: { orderBy: { createdAt: 'asc' }, take: 200 },
        messages: { orderBy: { createdAt: 'asc' }, take: 200 },
        events: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    return ok(reply, {
      id: campaign.id,
      name: campaign.name,
      channel: campaign.channel,
      status: campaign.status,
      subject: campaign.subject,
      body: campaign.body,
      scheduledAt: campaign.scheduledAt,
      startedAt: campaign.startedAt,
      completedAt: campaign.completedAt,
      createdAt: campaign.createdAt,
      stats: await campaignStats(campaign.id),
      emailConfigured: !!process.env.RESEND_API_KEY,
      whatsappConfigured: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
      recipients: campaign.recipients.map((r) => ({
        id: r.id,
        businessName: r.businessName,
        email: r.email,
        phone: r.phone,
        status: r.status,
        error: r.error,
        sentAt: r.sentAt,
        deliveredAt: r.deliveredAt,
        repliedAt: r.repliedAt,
      })),
      messages: campaign.messages.map((m) => ({
        id: m.id,
        subject: m.subject,
        body: m.body,
        status: m.status,
        error: m.error,
        sentAt: m.sentAt,
        providerMessageId: m.providerMessageId,
      })),
      events: campaign.events.map((e) => ({ id: e.id, type: e.type, at: e.createdAt, payload: parseJson(e.payload, {}) })),
    });
  });

  app.post('/api/campaigns/preview', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { body, subject, savedLeadId } = (req.body ?? {}) as { body?: string; subject?: string; savedLeadId?: string };
    if (!savedLeadId) throw new ApiError(422, 'Pick a lead to preview');
    const lead = await prisma.savedLead.findFirst({ where: { id: savedLeadId, orgId: ctx.orgId }, include: { business: true } });
    if (!lead) throw new ApiError(404, 'Lead not found');
    const contact = await primaryContactFor(lead.businessId, ctx.orgId);
    const variables = campaignVariables({
      businessName: lead.business.name,
      city: lead.business.city,
      industry: lead.business.industry,
      website: lead.business.website,
      contactName: contact?.name ?? null,
      senderName: ctx.user.name,
      senderCompany: ctx.org.name,
    });
    return ok(reply, {
      subject: renderTemplate(subject ?? '', variables),
      body: renderTemplate(body ?? '', variables),
      variables,
      recipient: contact?.email ?? lead.business.email ?? null,
    });
  });

  app.post('/api/campaigns/:id/test', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const to = String((req.body as { to?: string })?.to ?? '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new ApiError(422, 'A valid email is required');
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    const result = await sendEmail({
      to,
      subject: `[TEST] ${campaign.subject || campaign.name}`,
      html: campaign.body.replace(/\n/g, '<br/>'),
      text: campaign.body,
      orgId: ctx.orgId,
      campaignId: campaign.id,
    });
    return ok(reply, {
      status: result.status,
      provider: result.provider,
      error: result.error ?? null,
      note: result.status === 'NOT_CONFIGURED' ? 'No email provider is configured, so nothing was delivered. The test copy is in the local outbox.' : null,
    });
  });

  app.post('/api/campaigns/:id/launch', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const confirm = (req.body as { confirm?: boolean })?.confirm;
    if (confirm !== true) throw new ApiError(400, 'Launching sends real messages. Confirm explicitly to proceed.', 'CONFIRMATION_REQUIRED');
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    if (!['DRAFT', 'PAUSED', 'SCHEDULED'].includes(campaign.status)) {
      throw new ApiError(409, `Campaign is ${campaign.status.toLowerCase()} and cannot be launched`);
    }
    if (campaign.channel === 'EMAIL' && !process.env.RESEND_API_KEY) {
      throw new ApiError(400, 'No email provider is configured. Set RESEND_API_KEY before launching an email campaign.', 'PROVIDER_NOT_CONFIGURED');
    }
    if (campaign.channel === 'WHATSAPP' && !(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)) {
      throw new ApiError(400, 'WhatsApp Cloud API credentials are missing.', 'PROVIDER_NOT_CONFIGURED');
    }
    await prisma.campaign.update({
      where: { id },
      data: { status: campaign.scheduledAt && campaign.scheduledAt > new Date() ? 'SCHEDULED' : 'RUNNING' },
    });
    if (!campaign.scheduledAt || campaign.scheduledAt <= new Date()) {
      await enqueue({ type: 'CAMPAIGN_SEND_BATCH', payload: { campaignId: id }, orgId: ctx.orgId });
    }
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CAMPAIGN_LAUNCHED', entity: 'campaign', entityId: id });
    return ok(reply, { status: 'QUEUED', scheduledAt: campaign.scheduledAt });
  });

  /** Schedule (or reschedule) a draft. Nothing is sent until the worker reaches the time. */
  app.post('/api/campaigns/:id/schedule', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const raw = String((req.body as { scheduledAt?: string })?.scheduledAt ?? '');
    const when = new Date(raw);
    if (!raw || Number.isNaN(when.getTime())) throw new ApiError(422, 'A valid scheduledAt timestamp is required');
    if (when.getTime() < Date.now() + 60_000) throw new ApiError(422, 'Schedule the campaign at least a minute in the future');
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    if (!['DRAFT', 'SCHEDULED'].includes(campaign.status)) {
      throw new ApiError(409, `Campaign is ${campaign.status.toLowerCase()} and cannot be scheduled`);
    }
    if (campaign.channel === 'EMAIL' && !process.env.RESEND_API_KEY) {
      throw new ApiError(400, 'No email provider is configured. Set RESEND_API_KEY before scheduling an email campaign.', 'PROVIDER_NOT_CONFIGURED');
    }
    if (campaign.channel === 'WHATSAPP' && !(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)) {
      throw new ApiError(400, 'WhatsApp Cloud API credentials are missing.', 'PROVIDER_NOT_CONFIGURED');
    }
    await prisma.campaign.update({ where: { id }, data: { status: 'SCHEDULED', scheduledAt: when } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CAMPAIGN_SCHEDULED', entity: 'campaign', entityId: id, meta: { scheduledAt: when.toISOString() } });
    return ok(reply, { status: 'SCHEDULED', scheduledAt: when });
  });

  app.post('/api/campaigns/:id/unschedule', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    if (campaign.status !== 'SCHEDULED') throw new ApiError(409, 'Only a scheduled campaign can be returned to draft');
    await prisma.campaign.update({ where: { id }, data: { status: 'DRAFT', scheduledAt: null } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CAMPAIGN_UNSCHEDULED', entity: 'campaign', entityId: id });
    return ok(reply, { status: 'DRAFT' });
  });

  app.post('/api/campaigns/:id/pause', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    await prisma.campaign.update({ where: { id }, data: { status: 'PAUSED' } });
    return ok(reply, { status: 'PAUSED' });
  });

  app.post('/api/campaigns/:id/resume', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    if (campaign.status !== 'PAUSED') throw new ApiError(409, 'Only paused campaigns can resume');
    await prisma.campaign.update({ where: { id }, data: { status: 'RUNNING' } });
    await enqueue({ type: 'CAMPAIGN_SEND_BATCH', payload: { campaignId: id }, orgId: ctx.orgId });
    return ok(reply, { status: 'RUNNING' });
  });

  app.post('/api/campaigns/:id/cancel', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    await prisma.$transaction([
      prisma.campaign.update({ where: { id }, data: { status: 'CANCELED' } }),
      prisma.campaignMessage.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'SKIPPED', error: 'Campaign cancelled' } }),
      prisma.campaignRecipient.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'SKIPPED', error: 'Campaign cancelled' } }),
    ]);
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CAMPAIGN_CANCELED', entity: 'campaign', entityId: id });
    return ok(reply, { status: 'CANCELED' });
  });

  app.post('/api/campaigns/:id/retry-failed', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const campaign = await prisma.campaign.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!campaign) throw new ApiError(404, 'Campaign not found');
    const failed = await prisma.campaignRecipient.findMany({ where: { campaignId: id, status: { in: ['FAILED'] } } });
    if (failed.length === 0) return ok(reply, { retried: 0 });
    for (const recipient of failed) {
      await prisma.campaignMessage.updateMany({ where: { recipientId: recipient.id }, data: { status: 'QUEUED', error: null } });
      await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'QUEUED', error: null } });
    }
    await prisma.campaign.update({ where: { id }, data: { status: 'RUNNING' } });
    await enqueue({ type: 'CAMPAIGN_SEND_BATCH', payload: { campaignId: id }, orgId: ctx.orgId });
    return ok(reply, { retried: failed.length });
  });

  app.post('/api/campaigns/:id/mark-replied', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const recipientId = String((req.body as { recipientId?: string })?.recipientId ?? '');
    const recipient = await prisma.campaignRecipient.findFirst({ where: { id: recipientId, campaignId: id, campaign: { orgId: ctx.orgId } } });
    if (!recipient) throw new ApiError(404, 'Recipient not found');
    await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'REPLIED', repliedAt: new Date() } });
    return ok(reply, { status: 'REPLIED' });
  });

  app.post('/api/suppressions', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { value, channel, reason } = (req.body ?? {}) as { value?: string; channel?: string; reason?: string };
    if (!value || !['EMAIL', 'WHATSAPP'].includes(channel ?? '')) throw new ApiError(422, 'A value and channel are required');
    const normalized = channel === 'EMAIL' ? value.toLowerCase().trim() : value.replace(/\D/g, '');
    const record = await prisma.suppressionRecord.upsert({
      where: { orgId_value_channel: { orgId: ctx.orgId, value: normalized, channel: channel! } },
      update: { reason: reason?.slice(0, 200) ?? 'Added manually' },
      create: { orgId: ctx.orgId, value: normalized, channel: channel!, reason: reason?.slice(0, 200) ?? 'Added manually' },
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'SUPPRESSION_ADDED', entity: 'suppression', entityId: record.id });
    return ok(reply, record, 201);
  });

  app.get('/api/suppressions', async (req, reply) => {
    const ctx = await requireOrg(req);
    const records = await prisma.suppressionRecord.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' }, take: 200 });
    return ok(reply, { suppressions: records });
  });

  app.get('/api/integrations', async (req, reply) => {
    const ctx = await requireOrg(req);
    const rows = await prisma.integration.findMany({ where: { orgId: ctx.orgId } });
    const byProvider = Object.fromEntries(rows.map((r) => [r.provider, r]));
    const env = process.env;
    return ok(reply, {
      integrations: [
        {
          provider: 'resend',
          name: 'Resend (email delivery)',
          status: env.RESEND_API_KEY ? 'CONNECTED_VIA_ENV' : 'NOT_CONFIGURED',
          detail: env.RESEND_API_KEY ? 'Outbound email uses the platform key.' : 'Set RESEND_API_KEY on the API and worker.',
        },
        {
          provider: 'whatsapp',
          name: 'WhatsApp Business Platform',
          status: env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID ? 'CONNECTED_VIA_ENV' : 'NOT_CONFIGURED',
          detail: env.WHATSAPP_TOKEN ? 'Cloud API credentials present.' : 'Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID.',
        },
        {
          provider: 'gemini',
          name: 'Google Gemini',
          status: env.GEMINI_API_KEY ? 'CONNECTED_VIA_ENV' : 'NOT_CONFIGURED',
          detail: env.GEMINI_API_KEY ? 'AI planning, assistant and copy generation enabled.' : 'Set GEMINI_API_KEY. Deterministic fallbacks are active until then.',
        },
        {
          provider: 'razorpay',
          name: 'Razorpay',
          status: env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET ? 'CONNECTED_VIA_ENV' : 'NOT_CONFIGURED',
          detail: env.RAZORPAY_KEY_ID ? 'Checkout is live.' : 'Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
        },
        {
          provider: 'google_places',
          name: 'Google Places',
          status: env.GOOGLE_MAPS_API_KEY ? 'CONNECTED_VIA_ENV' : 'NOT_CONFIGURED',
          detail: env.GOOGLE_MAPS_API_KEY ? 'Used for discovery and review data.' : 'Optional. Overpass discovery is active without a key.',
        },
        {
          provider: 'webhook',
          name: 'Inbound webhooks',
          status: env.RESEND_WEBHOOK_SECRET && env.RAZORPAY_WEBHOOK_SECRET ? 'CONNECTED_VIA_ENV' : 'PARTIAL',
          detail: 'Signed endpoints: /api/webhooks/resend and /api/webhooks/razorpay.',
        },
      ],
      stored: rows.map((r) => ({ provider: r.provider, status: r.status, updatedAt: r.updatedAt, config: parseJson(r.config, {}) })),
      webhookUrls: {
        resend: `${env.API_URL ?? ''}/api/webhooks/resend`,
        razorpay: `${env.API_URL ?? ''}/api/webhooks/razorpay`,
      },
      actionRequired: [
        !env.RESEND_API_KEY ? 'Email delivery needs RESEND_API_KEY' : null,
        !env.GEMINI_API_KEY ? 'AI features run on deterministic fallbacks until GEMINI_API_KEY is set' : null,
        !env.RAZORPAY_KEY_ID ? 'Payments need Razorpay keys' : null,
      ].filter(Boolean),
    });
  });
}
