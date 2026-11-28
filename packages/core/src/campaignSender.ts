import { prisma } from './db.js';
import { env } from './env.js';
import { sendEmail, sendWhatsApp, unsubscribeUrl } from './mailer.js';
import { enqueue } from './jobs.js';

const BATCH_SIZE = 20;

function toHtml(text: string) {
  return `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:15px;line-height:1.6;color:#111827">${text
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, '<br/>').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'))}</p>`)
    .join('')}</div>`;
}

export async function processCampaignBatch(campaignId: string, jobId?: string): Promise<void> {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { org: true } });
  if (!campaign) throw new Error('Campaign not found');
  if (campaign.status === 'PAUSED' || campaign.status === 'CANCELED' || campaign.status === 'DRAFT') {
    return;
  }
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { status: 'RUNNING', startedAt: campaign.startedAt ?? new Date() },
  });

  const queued = await prisma.campaignMessage.findMany({
    where: { campaignId, status: 'QUEUED' },
    include: { recipient: true },
    take: BATCH_SIZE,
    orderBy: { createdAt: 'asc' },
  });

  if (queued.length === 0) {
    const remaining = await prisma.campaignMessage.count({ where: { campaignId, status: 'QUEUED' } });
    if (remaining === 0) {
      await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'COMPLETED', completedAt: new Date() } });
    }
    return;
  }

  let providerMissing = false;

  for (const message of queued) {
    const recipient = message.recipient;
    const address = campaign.channel === 'EMAIL' ? recipient.email : recipient.phone;
    if (!address) {
      await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'SKIPPED', error: 'Missing channel address' } });
      await prisma.campaignMessage.update({ where: { id: message.id }, data: { status: 'SKIPPED', error: 'Missing channel address' } });
      continue;
    }

    if (campaign.channel === 'LINKEDIN_MANUAL') {
      await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'SKIPPED', error: 'Manual LinkedIn outreach: copy the message and send it yourself.' } });
      await prisma.campaignMessage.update({ where: { id: message.id }, data: { status: 'SKIPPED', error: 'Manual channel' } });
      continue;
    }

    const suppression = await prisma.suppressionRecord.findFirst({
      where: {
        orgId: campaign.orgId,
        channel: campaign.channel,
        value: campaign.channel === 'EMAIL' ? address.toLowerCase() : address.replace(/\D/g, ''),
      },
    });
    if (suppression) {
      await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'UNSUBSCRIBED', error: `Suppressed: ${suppression.reason}` } });
      await prisma.campaignMessage.update({ where: { id: message.id }, data: { status: 'SKIPPED', error: `Suppressed: ${suppression.reason}` } });
      continue;
    }

    const preference = await prisma.communicationPreference.findFirst({
      where: { orgId: campaign.orgId, email: address.toLowerCase(), channel: campaign.channel, consent: false },
    });
    if (preference) {
      await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: 'UNSUBSCRIBED', error: 'Opt-out on record' } });
      await prisma.campaignMessage.update({ where: { id: message.id }, data: { status: 'SKIPPED', error: 'Opt-out on record' } });
      continue;
    }

    const body = message.body.replace('{{unsubscribe_url}}', campaign.channel === 'EMAIL' ? unsubscribeUrl(campaign.orgId, address) : '');
    const result =
      campaign.channel === 'EMAIL'
        ? await sendEmail({
            to: address,
            subject: message.subject || campaign.name,
            html: toHtml(body),
            text: body,
            orgId: campaign.orgId,
            campaignId: campaign.id,
            recipientId: recipient.id,
          })
        : await sendWhatsApp({ to: address, text: body });

    if (result.status === 'SENT') {
      await prisma.campaignMessage.update({
        where: { id: message.id },
        data: { status: 'SENT', provider: result.provider, providerMessageId: result.providerMessageId, sentAt: new Date(), error: null },
      });
      await prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'SENT', sentAt: new Date(), error: null },
      });
    } else if (result.status === 'NOT_CONFIGURED') {
      providerMissing = true;
      await prisma.campaignMessage.update({
        where: { id: message.id },
        data: { status: 'QUEUED', provider: result.provider, error: result.error },
      });
      await prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'QUEUED', error: result.error },
      });
    } else {
      await prisma.campaignMessage.update({
        where: { id: message.id },
        data: { status: 'FAILED', provider: result.provider, error: result.error },
      });
      await prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'FAILED', error: result.error },
      });
    }

    // Provider rate limits: stay well under 2 requests/second.
    await new Promise((resolve) => setTimeout(resolve, 550));
  }

  if (providerMissing) {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: 'PAUSED' },
    });
    if (jobId) {
      await prisma.job.update({
        where: { id: jobId },
        data: { status: 'FAILED', stage: 'provider_missing', lastError: 'Delivery provider is not configured; campaign paused. Configure RESEND_API_KEY (email) or WhatsApp Cloud API credentials, then resume.' },
      });
    }
    return;
  }

  const remaining = await prisma.campaignMessage.count({ where: { campaignId, status: 'QUEUED' } });
  if (remaining > 0) {
    await enqueue({ type: 'CAMPAIGN_SEND_BATCH', payload: { campaignId }, orgId: campaign.orgId });
  } else {
    await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'COMPLETED', completedAt: new Date() } });
  }
  if (jobId) {
    await prisma.job.update({ where: { id: jobId }, data: { progress: 100, stage: 'done' } });
  }
}

export const emailProviderConfigured = () => !!env.resendApiKey;
