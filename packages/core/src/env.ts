import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Minimal .env loader so every workspace entrypoint behaves identically. */
function loadEnvFiles() {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../../.env'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

loadEnvFiles();

const bool = (value: string | undefined, fallback = false) =>
  value === undefined || value === '' ? fallback : value === 'true' || value === '1';

const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.includes('dev-only'))) {
  throw new Error('SESSION_SECRET must be set to a strong unique value in production');
}
if (isProduction && bool(process.env.DEV_EXPOSE_TOKENS)) {
  throw new Error('DEV_EXPOSE_TOKENS must be false in production');
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProduction,
  databaseUrl: process.env.DATABASE_URL ?? 'file:./dev.db',
  appUrl: process.env.APP_URL ?? 'http://127.0.0.1:5173',
  apiUrl: process.env.API_URL ?? 'http://127.0.0.1:8787',
  port: Number.isFinite(Number(process.env.PORT)) && Number(process.env.PORT) > 0 ? Number(process.env.PORT) : 8787,
  webOrigin: process.env.WEB_ORIGIN ?? 'http://127.0.0.1:5173',
  sessionSecret: process.env.SESSION_SECRET ?? crypto.randomBytes(32).toString('hex'),
  cookieSecure: bool(process.env.COOKIE_SECURE, isProduction),
  devExposeTokens: bool(process.env.DEV_EXPOSE_TOKENS, !isProduction),
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.0-flash',
  overpassUrl: process.env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter',
  enableOverpass: bool(process.env.ENABLE_OVERPASS, true),
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY ?? '',
  resendApiKey: process.env.RESEND_API_KEY ?? '',
  resendWebhookSecret: process.env.RESEND_WEBHOOK_SECRET ?? '',
  emailFrom: process.env.EMAIL_FROM ?? 'Mantis Grid <outreach@example.com>',
  whatsappToken: process.env.WHATSAPP_TOKEN ?? '',
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? '',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID ?? '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET ?? '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
  billingDevMode: bool(process.env.BILLING_DEV_MODE, !isProduction),
  workerPollMs: Number(process.env.WORKER_POLL_MS ?? 1500),
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  sentryDsn: process.env.SENTRY_DSN ?? '',
  outboxDir: path.resolve(process.cwd(), 'uploads/outbox'),
};

export type ProviderHealth = {
  provider: string;
  configured: boolean;
  status: 'LIVE' | 'NOT_CONFIGURED' | 'DEGRADED';
  detail: string;
};

export function providerHealth(): ProviderHealth[] {
  return [
    {
      provider: 'OpenStreetMap Overpass',
      configured: env.enableOverpass,
      status: env.enableOverpass ? 'LIVE' : 'NOT_CONFIGURED',
      detail: env.enableOverpass
        ? 'Public Overpass API used for live business discovery. No key required.'
        : 'Disabled via ENABLE_OVERPASS.',
    },
    {
      provider: 'Google Places',
      configured: !!env.googleMapsApiKey,
      status: env.googleMapsApiKey ? 'LIVE' : 'NOT_CONFIGURED',
      detail: env.googleMapsApiKey
        ? 'Places Text Search enabled for discovery and map enrichment.'
        : 'Set GOOGLE_MAPS_API_KEY to enable Places discovery (billed by Google).',
    },
    {
      provider: 'Gemini',
      configured: !!env.geminiApiKey,
      status: env.geminiApiKey ? 'LIVE' : 'NOT_CONFIGURED',
      detail: env.geminiApiKey
        ? `Structured planning and copy generation with ${env.geminiModel}.`
        : 'No key: deterministic planner and template copy are used and labelled as such.',
    },
    {
      provider: 'Resend',
      configured: !!env.resendApiKey,
      status: env.resendApiKey ? 'LIVE' : 'NOT_CONFIGURED',
      detail: env.resendApiKey
        ? 'Transactional email delivery enabled.'
        : 'No key: messages are queued to the local outbox and marked not sent.',
    },
    {
      provider: 'WhatsApp Cloud API',
      configured: !!(env.whatsappToken && env.whatsappPhoneNumberId),
      status: env.whatsappToken && env.whatsappPhoneNumberId ? 'LIVE' : 'NOT_CONFIGURED',
      detail:
        env.whatsappToken && env.whatsappPhoneNumberId
          ? 'Outbound template messages enabled.'
          : 'Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to enable WhatsApp delivery.',
    },
    {
      provider: 'Razorpay',
      configured: !!(env.razorpayKeyId && env.razorpayKeySecret),
      status: env.razorpayKeyId && env.razorpayKeySecret ? 'LIVE' : 'NOT_CONFIGURED',
      detail:
        env.razorpayKeyId && env.razorpayKeySecret
          ? 'Orders are created with the Razorpay API and verified by signature.'
          : env.billingDevMode
            ? 'Dev mode: payments can be simulated locally and are labelled simulated.'
            : 'Set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET to enable checkout.',
    },
  ];
}
