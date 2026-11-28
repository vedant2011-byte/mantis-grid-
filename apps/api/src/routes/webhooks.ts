import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma, env, writeAudit } from '@grid/core';
import { ApiError, ok } from '../http.js';
import { applyPaidPayment } from './billing.js';
import { verifyUnsubscribeToken } from '@grid/core';

/** Svix-style signature verification used by Resend webhooks. */
function verifySvix(secret: string, headers: Record<string, string | string[] | undefined>, raw: string) {
  const id = headers['svix-id'];
  const timestamp = headers['svix-timestamp'];
  const signatureHeader = headers['svix-signature'];
  if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof signatureHeader !== 'string') return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', secretBytes).update(`${id}.${timestamp}.${raw}`).digest('base64');
  return signatureHeader.split(' ').some((part) => {
    const value = part.includes(',') ? part.split(',')[1] : part;
    try {
      return crypto.timingSafeEqual(Buffer.from(value), Buffer.from(expected));
    } catch {
      return false;
    }
  });
}

export async function webhookRoutes(app: FastifyInstance) {
  app.post('/api/webhooks/razorpay', async (req, reply) => {
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    if (!env.razorpayWebhookSecret) {
      throw new ApiError(503, 'RAZORPAY_WEBHOOK_SECRET is not configured; webhook rejected', 'PROVIDER_NOT_CONFIGURED');
    }
    const signature = req.headers['x-razorpay-signature'];
    if (typeof signature !== 'string') throw new ApiError(400, 'Missing signature');
    const expected = crypto.createHmac('sha256', env.razorpayWebhookSecret).update(raw).digest('hex');
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      throw new ApiError(400, 'Invalid webhook signature', 'SIGNATURE_INVALID');
    }
    const body = JSON.parse(raw) as {
      event?: string;
      payload?: { payment?: { entity?: { id: string; order_id: string; status: string } } };
    };
    const eventId = signature.slice(0, 32) + (body.event ?? '');
    const existing = await prisma.webhookEvent.findUnique({ where: { eventId } });
    if (existing) return ok(reply, { duplicate: true });

    const event = await prisma.webhookEvent.create({
      data: { provider: 'razorpay', eventId, payload: raw.slice(0, 50_000), status: 'RECEIVED' },
    });

    try {
      const entity = body.payload?.payment?.entity;
      if (body.event === 'payment.captured' && entity?.order_id) {
        const payment = await prisma.payment.findFirst({ where: { providerOrderId: entity.order_id } });
        if (payment) {
          await applyPaidPayment({ paymentId: payment.id, providerPaymentId: entity.id, raw: raw.slice(0, 20_000) });
        }
      } else if (body.event === 'payment.failed' && entity?.order_id) {
        await prisma.payment.updateMany({ where: { providerOrderId: entity.order_id, status: 'CREATED' }, data: { status: 'FAILED' } });
      }
      await prisma.webhookEvent.update({ where: { id: event.id }, data: { status: 'PROCESSED', processedAt: new Date() } });
    } catch (error) {
      await prisma.webhookEvent.update({
        where: { id: event.id },
        data: { status: 'FAILED', processedAt: new Date(), payload: `${raw.slice(0, 10_000)}\nERROR:${(error as Error).message}` },
      });
      throw error;
    }
    return ok(reply, { received: true });
  });

  app.post('/api/webhooks/resend', async (req, reply) => {
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    if (!env.resendWebhookSecret) {
      throw new ApiError(503, 'RESEND_WEBHOOK_SECRET is not configured; webhook rejected', 'PROVIDER_NOT_CONFIGURED');
    }
    if (!verifySvix(env.resendWebhookSecret, req.headers, raw)) {
      throw new ApiError(400, 'Invalid webhook signature', 'SIGNATURE_INVALID');
    }
    const body = JSON.parse(raw) as {
      type?: string;
      created_at?: string;
      data?: { email_id?: string; to?: string[]; bounce?: { message?: string } };
    };
    const eventId = req.headers['svix-id'];
    if (typeof eventId !== 'string') throw new ApiError(400, 'Missing svix-id');
    const duplicate = await prisma.webhookEvent.findUnique({ where: { eventId } });
    if (duplicate) return ok(reply, { duplicate: true });

    const type = body.type ?? 'unknown';
    const message = body.data?.email_id
      ? await prisma.campaignMessage.findFirst({ where: { providerMessageId: body.data.email_id }, include: { recipient: true } })
      : null;

    await prisma.webhookEvent.create({
      data: { provider: 'resend', eventId, payload: raw.slice(0, 50_000), status: 'PROCESSED', processedAt: new Date() },
    });

    if (message) {
      await prisma.emailEvent.create({
        data: {
          campaignId: message.campaignId,
          recipientId: message.recipientId,
          provider: 'resend',
          providerEventId: `${eventId}:${type}`,
          type,
          payload: raw.slice(0, 20_000),
        },
      });
      const statusMap: Record<string, string> = {
        'email.delivered': 'DELIVERED',
        'email.bounced': 'BOUNCED',
        'email.complained': 'UNSUBSCRIBED',
        'email.opened': 'DELIVERED',
      };
      const newStatus = statusMap[type];
      if (newStatus && message.recipient) {
        await prisma.campaignRecipient.update({
          where: { id: message.recipientId },
          data: {
            status: newStatus === 'DELIVERED' ? (message.recipient.status === 'REPLIED' ? 'REPLIED' : 'DELIVERED') : newStatus,
            deliveredAt: newStatus === 'DELIVERED' ? new Date() : message.recipient.deliveredAt,
            error: type === 'email.bounced' ? (body.data?.bounce?.message ?? 'Bounced') : message.recipient.error,
          },
        });
      }
      if (type === 'email.bounced' || type === 'email.complained') {
        const address = message.recipient?.email;
        if (address) {
          const campaign = await prisma.campaign.findUnique({ where: { id: message.campaignId }, select: { orgId: true } });
          if (campaign) {
            await prisma.suppressionRecord.upsert({
              where: { orgId_value_channel: { orgId: campaign.orgId, value: address.toLowerCase(), channel: 'EMAIL' } },
              update: { reason: type },
              create: { orgId: campaign.orgId, value: address.toLowerCase(), channel: 'EMAIL', reason: type },
            });
          }
        }
      }
    }
    return ok(reply, { received: true });
  });

  app.get('/unsubscribe', async (req, reply) => {
    const token = String((req.query as { token?: string })?.token ?? '');
    const parsed = verifyUnsubscribeToken(token);
    if (!parsed) throw new ApiError(400, 'This unsubscribe link is invalid or has been altered.');
    reply.type('text/html; charset=utf-8');
    return reply.send(`<!doctype html><html><head><meta charset="utf-8"><title>Unsubscribe</title>
      <style>body{font-family:ui-sans-serif,system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:grid;place-items:center;height:100vh;margin:0}main{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;max-width:460px}h1{font-size:20px;margin:0 0 12px}p{color:#475569;line-height:1.6}button{background:#0f172a;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:14px;cursor:pointer}</style>
      </head><body><main><h1>Unsubscribe ${parsed.email}</h1>
      <p>Confirm that you no longer want outreach email from this workspace. This blocks future sends to this address.</p>
      <form method="POST" action="/api/unsubscribe"><input type="hidden" name="token" value="${token}" />
      <button type="submit">Unsubscribe me</button></form></main></body></html>`);
  });

  app.post('/api/unsubscribe', async (req, reply) => {
    const token = String((req.body as { token?: string })?.token ?? '');
    const parsed = verifyUnsubscribeToken(token);
    if (!parsed) throw new ApiError(400, 'Invalid unsubscribe token');
    await prisma.suppressionRecord.upsert({
      where: { orgId_value_channel: { orgId: parsed.orgId, value: parsed.email.toLowerCase(), channel: 'EMAIL' } },
      update: { reason: 'Recipient unsubscribed' },
      create: { orgId: parsed.orgId, value: parsed.email.toLowerCase(), channel: 'EMAIL', reason: 'Recipient unsubscribed' },
    });
    await prisma.communicationPreference.upsert({
      where: { orgId_email_channel: { orgId: parsed.orgId, email: parsed.email.toLowerCase(), channel: 'EMAIL' } },
      update: { consent: false },
      create: { orgId: parsed.orgId, email: parsed.email.toLowerCase(), channel: 'EMAIL', consent: false, source: 'unsubscribe_link' },
    });
    await prisma.campaignRecipient.updateMany({
      where: { email: parsed.email, status: { in: ['QUEUED', 'SENT', 'DELIVERED'] } },
      data: { status: 'UNSUBSCRIBED' },
    });
    await writeAudit({ orgId: parsed.orgId, action: 'UNSUBSCRIBED', entity: 'suppression', entityId: parsed.email });
    reply.type('text/html; charset=utf-8');
    return reply.send('<!doctype html><html><body style="font-family:system-ui;padding:40px"><h1>You are unsubscribed</h1><p>No further outreach email will be sent to this address from this workspace.</p></body></html>');
  });
}
