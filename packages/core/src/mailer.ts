import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from './env.js';
import { hmacSha256Hex, timingSafeEqualHex } from './crypto.js';

export type DeliveryResult = {
  status: 'SENT' | 'FAILED' | 'NOT_CONFIGURED';
  provider: 'resend' | 'outbox' | 'whatsapp_cloud';
  providerMessageId?: string;
  error?: string;
};

export function unsubscribeToken(orgId: string, email: string) {
  const payload = `${orgId}:${email.toLowerCase()}`;
  const sig = hmacSha256Hex(env.sessionSecret, payload);
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifyUnsubscribeToken(token: string): { orgId: string; email: string } | null {
  try {
    const raw = Buffer.from(token, 'base64url').toString('utf8');
    const parts = raw.split(':');
    if (parts.length !== 3) return null;
    const [orgId, email, sig] = parts;
    const expected = hmacSha256Hex(env.sessionSecret, `${orgId}:${email}`);
    if (!timingSafeEqualHex(sig, expected)) return null;
    return { orgId, email };
  } catch {
    return null;
  }
}

export function unsubscribeUrl(orgId: string, email: string) {
  return `${env.appUrl}/unsubscribe?token=${unsubscribeToken(orgId, email)}`;
}

/** Sends through Resend when configured; otherwise writes a local outbox copy. */
export async function sendEmail(input: {
  to: string;
  subject: string;
  html: string;
  text: string;
  orgId: string;
  campaignId?: string;
  recipientId?: string;
}): Promise<DeliveryResult> {
  const footer = `
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0" />
    <p style="font-size:12px;color:#6b7280">Sent by ${env.emailFrom} on behalf of the workspace that created this campaign.
    <a href="${unsubscribeUrl(input.orgId, input.to)}">Unsubscribe</a></p>`;
  const html = input.html.includes('Unsubscribe') ? input.html : `${input.html}${footer}`;
  const text = input.text.includes('Unsubscribe') ? input.text : `${input.text}\n\nUnsubscribe: ${unsubscribeUrl(input.orgId, input.to)}`;

  if (!env.resendApiKey) {
    try {
      const dir = path.join(env.outboxDir, input.campaignId ?? 'single');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, `${input.recipientId ?? crypto.randomUUID()}.json`),
        JSON.stringify(
          { to: input.to, subject: input.subject, html, text, createdAt: new Date().toISOString(), delivery: 'NOT_SENT_PROVIDER_MISSING' },
          null,
          2,
        ),
      );
    } catch {
      // outbox write failure must not look like a delivery
    }
    return {
      status: 'NOT_CONFIGURED',
      provider: 'outbox',
      error: 'RESEND_API_KEY is not configured. The message was written to the local outbox and was not sent.',
    };
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: env.emailFrom, to: [input.to], subject: input.subject, html, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return { status: 'FAILED', provider: 'resend', error: `Resend HTTP ${response.status}: ${body.slice(0, 300)}` };
    }
    const json = (await response.json()) as { id?: string };
    return { status: 'SENT', provider: 'resend', providerMessageId: json.id };
  } catch (error) {
    return { status: 'FAILED', provider: 'resend', error: error instanceof Error ? error.message : 'network failure' };
  }
}

/** WhatsApp Cloud API text message. Requires an approved template outside 24h windows. */
export async function sendWhatsApp(input: { to: string; text: string }): Promise<DeliveryResult> {
  if (!env.whatsappToken || !env.whatsappPhoneNumberId) {
    return { status: 'NOT_CONFIGURED', provider: 'whatsapp_cloud', error: 'WhatsApp Cloud API credentials are not configured.' };
  }
  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${env.whatsappPhoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.whatsappToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: input.to.replace(/\D/g, ''),
        type: 'text',
        text: { body: input.text },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
    if (!response.ok) {
      return { status: 'FAILED', provider: 'whatsapp_cloud', error: body.error?.message ?? `HTTP ${response.status}` };
    }
    return { status: 'SENT', provider: 'whatsapp_cloud', providerMessageId: body.messages?.[0]?.id };
  } catch (error) {
    return { status: 'FAILED', provider: 'whatsapp_cloud', error: error instanceof Error ? error.message : 'network failure' };
  }
}
