import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import {
  env,
  prisma,
  providerHealth,
  captureException,
  sentryConfigured,
  InsufficientCreditsError,
  ForbiddenError,
} from '@grid/core';
import { ApiError, assertSameOrigin } from './http.js';
import { authRoutes } from './routes/auth.js';
import { discoveryRoutes } from './routes/discovery.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { assistantRoutes } from './routes/assistant.js';
import { campaignRoutes } from './routes/campaigns.js';
import { billingRoutes } from './routes/billing.js';
import { adminRoutes } from './routes/admin.js';
import { fileRoutes } from './routes/files.js';
import { webhookRoutes } from './routes/webhooks.js';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    // Structured JSON to stdout; no pretty-printer dependency in this install.
    logger: { level: env.logLevel },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: [env.webOrigin, env.appUrl],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  await app.register(rateLimit, {
    max: 400,
    timeWindow: '1 minute',
    allowList: [],
    keyGenerator: (req) => req.ip,
  });

  // Keep the raw body for signature verification, then parse normally.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    (req as unknown as { rawBody?: string }).rawBody = body as string;
    if (!body || (typeof body === 'string' && body.trim() === '')) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(400, 'Malformed JSON body', 'BAD_JSON'), undefined);
    }
  });

  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith('/api')) assertSameOrigin(req);
  });

  // Baseline response hardening. Applied to every response, including errors.
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (env.isProduction) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    return payload;
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({ error: { message: error.message, code: error.code, details: error.details ?? null } });
    }
    if (error instanceof ZodError) {
      return reply.code(422).send({ error: { message: 'Please check the submitted values', code: 'VALIDATION_FAILED', details: error.flatten() } });
    }
    if (error instanceof InsufficientCreditsError) {
      return reply.code(402).send({ error: { message: error.message, code: error.code, details: { required: error.required, available: error.available } } });
    }
    if (error instanceof ForbiddenError) {
      return reply.code(403).send({ error: { message: error.message, code: 'FORBIDDEN' } });
    }
    const failure = error as { statusCode?: number; code?: string; message?: string };
    const statusCode = failure.statusCode;
    if (statusCode && statusCode < 500) {
      return reply.code(statusCode).send({ error: { message: failure.message ?? 'Request failed', code: failure.code ?? 'REQUEST_ERROR' } });
    }
    const prismaCode = failure.code;
    if (prismaCode === 'P2002') {
      return reply.code(409).send({ error: { message: 'That record already exists', code: 'CONFLICT' } });
    }
    if (prismaCode === 'P2025') {
      return reply.code(404).send({ error: { message: 'Record not found', code: 'NOT_FOUND' } });
    }
    req.log.error({ err: error }, 'unhandled request error');
    void captureException(error, { url: req.url, method: req.method, reqId: req.id });
    return reply.code(500).send({
      error: {
        message: env.isProduction ? 'Something went wrong. The error has been logged.' : (failure.message ?? 'Internal error'),
        code: 'INTERNAL',
      },
    });
  });

  app.get('/api/health', async (_req, reply) => {
    let database = 'down';
    try {
      await prisma.$queryRaw`SELECT 1`;
      database = 'up';
    } catch {
      database = 'down';
    }
    const providers = providerHealth();
    return reply.code(database === 'up' ? 200 : 503).send({
      status: database === 'up' ? 'ok' : 'degraded',
      database,
      environment: env.nodeEnv,
      errorReporting: sentryConfigured() ? 'sentry' : 'none',
      providers: providers.map((p) => ({ provider: p.provider, status: p.status })),
      time: new Date().toISOString(),
    });
  });

  await app.register(authRoutes);
  await app.register(discoveryRoutes);
  await app.register(dashboardRoutes);
  await app.register(assistantRoutes);
  await app.register(campaignRoutes);
  await app.register(billingRoutes);
  await app.register(adminRoutes);
  await app.register(fileRoutes);
  await app.register(webhookRoutes);

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: { message: `No route for ${req.method} ${req.url}`, code: 'NOT_FOUND' } });
  });

  return app;
}
