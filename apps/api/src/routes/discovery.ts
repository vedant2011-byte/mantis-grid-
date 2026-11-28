import type { FastifyInstance } from 'fastify';
import { searchRequestSchema, searchSpecSchema, searchSpecSchema as spec } from '@grid/shared';
import {
  prisma,
  json,
  parseJson,
  planSearch,
  estimateCredits,
  enqueue,
  cancelJob,
  requireOrgAccess,
  chargeCredits,
  costOf,
  analyseWebsite,
  detectSignalsFromAnalysis,
  recomputeScore,
  latestAnalysis,
  getBusinessProfile,
  enrichBusiness,
  saveLead,
  getMapPins,
  listSearchResults,
  writeAudit,
  parseWeights,
} from '@grid/core';
import { ApiError, ok, pageParams, parseBody, requireOrg, type AuthedUser } from '../http.js';

export async function discoveryRoutes(app: FastifyInstance) {
  /** Plan only: creates a draft search, charges nothing. */
  app.post('/api/searches/plan', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(searchRequestSchema, req.body);
    const planned = await planSearch(body.prompt);
    const searchSpec = body.limitOverride
      ? searchSpecSchema.parse({ ...planned.spec, limit: body.limitOverride })
      : planned.spec;
    const search = await prisma.search.create({
      data: {
        orgId: ctx.orgId,
        userId: ctx.user.id,
        prompt: body.prompt,
        spec: json(searchSpec),
        plan: json(planned.plan),
        status: 'AWAITING_CONFIRMATION',
        estimatedCredits: estimateCredits(searchSpec.limit),
        parserSource: planned.source,
      },
    });
    return ok(reply, {
      searchId: search.id,
      spec: searchSpec,
      plan: planned.plan,
      parserSource: planned.source,
      warnings: planned.warnings,
      estimatedCredits: estimateCredits(searchSpec.limit),
      balance: (await prisma.creditAccount.findUnique({ where: { orgId: ctx.orgId } }))?.balance ?? 0,
    }, 201);
  });

  app.post('/api/searches', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(searchRequestSchema, req.body);
    const planned = await planSearch(body.prompt);
    const created = await prisma.search.create({
      data: {
        orgId: ctx.orgId,
        userId: ctx.user.id,
        prompt: body.prompt,
        spec: json(planned.spec),
        plan: json(planned.plan),
        status: 'AWAITING_CONFIRMATION',
        estimatedCredits: estimateCredits(planned.spec.limit),
        parserSource: planned.source,
      },
    });
    return ok(reply, { id: created.id, spec: planned.spec, plan: planned.plan, warnings: planned.warnings, source: planned.source }, 201);
  });

  app.patch('/api/searches/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    if (!['AWAITING_CONFIRMATION', 'PLANNING', 'FAILED'].includes(search.status)) {
      throw new ApiError(409, 'This search can no longer be edited');
    }
    const spec = parseBody(searchSpecSchema, { ...parseJson(search.spec, {}), ...(req.body as object) });
    const updated = await prisma.search.update({
      where: { id },
      data: { spec: json(spec), estimatedCredits: estimateCredits(spec.limit), status: 'AWAITING_CONFIRMATION' },
    });
    return ok(reply, { id: updated.id, spec, estimatedCredits: updated.estimatedCredits });
  });

  app.post('/api/searches/:id/run', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    if (!['AWAITING_CONFIRMATION', 'PLANNING', 'FAILED'].includes(search.status)) {
      throw new ApiError(409, `This search is ${search.status.toLowerCase()} and cannot be started again`);
    }
    const spec = searchSpecSchema.parse(parseJson(search.spec, {}));
    const account = await prisma.creditAccount.findUnique({ where: { orgId: ctx.orgId } });
    const balance = account?.balance ?? 0;
    const required = estimateCredits(spec.limit);
    if (balance < costOf('DISCOVERY_PER_LEAD')) {
      throw new ApiError(402, `This search needs credits: you have ${balance}. Top up to run discovery.`, 'INSUFFICIENT_CREDITS');
    }

    await prisma.search.update({ where: { id }, data: { status: 'QUEUED', error: null } });
    const job = await enqueue({
      type: 'SEARCH_RUN',
      payload: { searchId: id },
      orgId: ctx.orgId,
      maxAttempts: 2,
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'SEARCH_QUEUED', entity: 'search', entityId: id, meta: { required, balance } });
    return ok(reply, {
      id,
      status: 'QUEUED',
      jobId: job.id,
      estimatedCredits: required,
      balance,
      note:
        balance < required
          ? `You can afford about ${Math.floor(balance / 5)} leads of the ${spec.limit} requested; the run stops at the affordable count and only charges for saved leads.`
          : null,
    }, 202);
  });

  app.get('/api/searches', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { page, pageSize } = pageParams(req);
    const [rows, total] = await Promise.all([
      prisma.search.findMany({
        where: { orgId: ctx.orgId },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.search.count({ where: { orgId: ctx.orgId } }),
    ]);
    const jobs = await prisma.job.findMany({
      where: { type: 'SEARCH_RUN', payload: { contains: '' }, orgId: ctx.orgId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return ok(reply, {
      total,
      page,
      pageSize,
      searches: rows.map((s) => {
        const job = jobs.find((j) => j.payload.includes(s.id));
        return {
          id: s.id,
          prompt: s.prompt,
          status: s.status,
          resultCount: s.resultCount,
          estimatedCredits: s.estimatedCredits,
          actualCredits: s.actualCredits,
          parserSource: s.parserSource,
          error: s.error,
          createdAt: s.createdAt,
          completedAt: s.completedAt,
          progress: job ? { progress: job.progress, stage: job.stage, status: job.status } : null,
          spec: parseJson(s.spec, null),
        };
      }),
    });
  });

  app.get('/api/searches/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const { page, pageSize, query } = pageParams(req);
    const result = await listSearchResults({
      orgId: ctx.orgId,
      searchId: id,
      page,
      pageSize,
      minScore: query.minScore ? Number(query.minScore) : undefined,
      websiteStatus: query.websiteStatus,
      signal: query.signal,
      sort: (query.sort as 'score' | 'recent' | 'name') || 'score',
    });
    if (!result) throw new ApiError(404, 'Search not found');
    const job = await prisma.job.findFirst({
      where: { orgId: ctx.orgId, type: 'SEARCH_RUN', payload: { contains: id } },
      orderBy: { createdAt: 'desc' },
    });
    return ok(reply, {
      search: {
        id: result.search.id,
        prompt: result.search.prompt,
        status: result.search.status,
        spec: parseJson(result.search.spec, {}),
        plan: parseJson(result.search.plan, {}),
        providerSummary: parseJson(result.search.providerSummary, []),
        estimatedCredits: result.search.estimatedCredits,
        actualCredits: result.search.actualCredits,
        resultCount: result.search.resultCount,
        parserSource: result.search.parserSource,
        error: result.search.error,
        createdAt: result.search.createdAt,
        completedAt: result.search.completedAt,
      },
      job: job ? { id: job.id, status: job.status, progress: job.progress, stage: job.stage, lastError: job.lastError } : null,
      total: result.total,
      page,
      pageSize,
      results: result.rows.map((row) => ({
        id: row.business.id,
        name: row.business.name,
        industry: row.business.industry,
        category: row.business.category,
        city: row.business.city,
        address: row.business.address,
        website: row.business.website,
        websiteStatus: row.business.websiteStatus,
        phone: row.business.phone,
        email: row.business.email,
        rating: row.business.rating,
        reviewCount: row.business.reviewCount,
        lat: row.business.lat,
        lng: row.business.lng,
        source: row.business.source,
        confidence: row.business.confidence,
        lastVerifiedAt: row.business.lastVerifiedAt,
        score: row.score,
        saved: row.business.savedLeads.length > 0,
        signals: row.business.signals.map((s) => ({ type: s.type, description: s.description, confidence: s.confidence, relevance: s.relevance, sourceUrl: s.sourceUrl })),
        analysis: row.business.analyses[0]
          ? {
              reachable: row.business.analyses[0].reachable,
              qualityScore: row.business.analyses[0].qualityScore,
              httpStatus: row.business.analyses[0].httpStatus,
              createdAt: row.business.analyses[0].createdAt,
              issues: parseJson(row.business.analyses[0].issues, []),
            }
          : null,
        contacts: row.business.contacts.map((c) => ({ id: c.id, name: c.name, role: c.role, email: c.email, emailStatus: c.emailStatus, phone: c.phone })),
      })),
    });
  });

  /** Server-Sent Events: real job progress, not simulated. */
  app.get('/api/searches/:id/events', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let closed = false;
    req.raw.on('close', () => {
      closed = true;
    });
    const send = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    for (let i = 0; i < 240 && !closed; i++) {
      const [fresh, job] = await Promise.all([
        prisma.search.findUnique({ where: { id } }),
        prisma.job.findFirst({ where: { orgId: ctx.orgId, type: 'SEARCH_RUN', payload: { contains: id } }, orderBy: { createdAt: 'desc' } }),
      ]);
      if (!fresh) break;
      send('progress', {
        status: fresh.status,
        progress: job?.progress ?? 0,
        stage: job?.stage ?? 'queued',
        resultCount: fresh.resultCount,
        error: fresh.error,
        lastError: job?.lastError ?? null,
      });
      if (['COMPLETED', 'FAILED', 'CANCELED'].includes(fresh.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    reply.raw.end();
  });

  app.post('/api/searches/:id/cancel', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    if (['COMPLETED'].includes(search.status)) throw new ApiError(409, 'Completed searches cannot be cancelled');
    const jobs = await prisma.job.findMany({ where: { orgId: ctx.orgId, type: 'SEARCH_RUN', payload: { contains: id }, status: { in: ['QUEUED', 'RUNNING'] } } });
    for (const job of jobs) await cancelJob(job.id);
    await prisma.search.update({ where: { id }, data: { status: 'CANCELED', completedAt: new Date() } });
    return ok(reply, { canceled: true });
  });

  app.post('/api/searches/:id/retry', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    if (search.status !== 'FAILED') throw new ApiError(409, 'Only failed searches can be retried');
    await prisma.search.update({ where: { id }, data: { status: 'QUEUED', error: null } });
    await enqueue({ type: 'SEARCH_RUN', payload: { searchId: id }, orgId: ctx.orgId, maxAttempts: 2 });
    return ok(reply, { status: 'QUEUED' }, 202);
  });

  app.delete('/api/searches/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const search = await prisma.search.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!search) throw new ApiError(404, 'Search not found');
    if (['RUNNING', 'QUEUED'].includes(search.status)) throw new ApiError(409, 'Cancel the search before deleting it');
    await prisma.search.delete({ where: { id } });
    return ok(reply, { deleted: true });
  });

  app.get('/api/businesses/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const profile = await getBusinessProfile(id, ctx.orgId);
    if (!profile) throw new ApiError(404, 'Business not found');
    const visible = await prisma.searchResult.count({ where: { businessId: id, search: { orgId: ctx.orgId } } });
    const saved = await prisma.savedLead.count({ where: { businessId: id, orgId: ctx.orgId } });
    if (visible === 0 && saved === 0) throw new ApiError(404, 'Business not found');
    return ok(reply, profile);
  });

  app.post('/api/businesses/:id/analyze', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const business = await prisma.business.findUnique({ where: { id } });
    if (!business) throw new ApiError(404, 'Business not found');
    const visible = await prisma.searchResult.count({ where: { businessId: id, search: { orgId: ctx.orgId } } });
    const saved = await prisma.savedLead.count({ where: { businessId: id, orgId: ctx.orgId } });
    if (!visible && !saved) throw new ApiError(404, 'Business not found');
    if (!business.website) throw new ApiError(422, 'No website on record to analyse', 'NO_WEBSITE');

    const charge = await chargeCredits({
      orgId: ctx.orgId,
      userId: ctx.user.id,
      operation: 'WEBSITE_ANALYSIS',
      amount: costOf('WEBSITE_ANALYSIS'),
      referenceId: id,
      note: 'Manual website analysis',
    });
    const result = await analyseWebsite(business.website, { deep: true });
    const analysis = await prisma.websiteAnalysis.create({
      data: {
        businessId: id,
        url: result.url,
        reachable: result.reachable,
        https: result.https,
        httpStatus: result.httpStatus,
        responseMs: result.responseMs,
        title: result.title,
        mobileFriendly: result.mobileFriendly,
        technologies: json(result.technologies),
        seo: json(result.seo),
        issues: json(result.issues),
        evidence: json(result.evidence),
        qualityScore: result.qualityScore,
        robotsAllowed: result.robotsAllowed,
        error: result.error,
      },
    });
    const signals = detectSignalsFromAnalysis(result, {
      name: business.name,
      website: business.website,
      rating: business.rating,
      reviewCount: business.reviewCount,
    });
    for (const signal of signals) {
      await prisma.businessSignal.upsert({
        where: { businessId_type: { businessId: id, type: signal.type } },
        update: { description: signal.description, evidence: json(signal.evidence), sourceUrl: signal.sourceUrl, confidence: signal.confidence, relevance: signal.relevance, detectedAt: new Date(), expiresAt: signal.expiresAt },
        create: { businessId: id, type: signal.type, description: signal.description, evidence: json(signal.evidence), sourceUrl: signal.sourceUrl, confidence: signal.confidence, relevance: signal.relevance, expiresAt: signal.expiresAt },
      });
    }
    await prisma.business.update({
      where: { id },
      data: {
        websiteStatus: result.reachable ? 'PRESENT' : 'BROKEN',
        lastVerifiedAt: new Date(),
        email: business.email ?? result.emails[0] ?? null,
        phone: business.phone ?? result.phones[0] ?? null,
      },
    });
    const org = await prisma.organization.findUnique({ where: { id: ctx.orgId } });
    const score = await recomputeScore({ businessId: id, orgId: ctx.orgId, weights: parseWeights(org?.scoringWeights) });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'WEBSITE_ANALYSED', entity: 'business', entityId: id, meta: { qualityScore: result.qualityScore } });
    return ok(reply, {
      analysis: { ...analysis, issues: parseJson(analysis.issues, []), evidence: parseJson(analysis.evidence, []) },
      signals,
      score: score.score,
      creditsCharged: Math.abs(charge.transaction.amount),
      robotsAllowed: result.robotsAllowed,
    });
  });

  app.post('/api/businesses/:id/enrich', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const level = (req.body as { level?: string })?.level === 'ADVANCED' ? 'ADVANCED' : 'STANDARD';
    const visible = await prisma.searchResult.count({ where: { businessId: id, search: { orgId: ctx.orgId } } });
    const saved = await prisma.savedLead.count({ where: { businessId: id, orgId: ctx.orgId } });
    if (!visible && !saved) throw new ApiError(404, 'Business not found');
    const result = await enrichBusiness({ orgId: ctx.orgId, userId: ctx.user.id, businessId: id, level });
    await recomputeScore({ businessId: id, orgId: ctx.orgId });
    return ok(reply, result);
  });

  app.post('/api/leads/save', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { businessId, stageKey } = (req.body ?? {}) as { businessId?: string; stageKey?: string };
    if (!businessId) throw new ApiError(422, 'businessId is required');
    const visible = await prisma.searchResult.count({ where: { businessId, search: { orgId: ctx.orgId } } });
    if (!visible) throw new ApiError(403, 'That business was not discovered by this workspace');
    const result = await saveLead({ orgId: ctx.orgId, userId: ctx.user.id, businessId, stageKey });
    return ok(reply, { id: result.lead.id, created: result.created }, result.created ? 201 : 200);
  });

  app.post('/api/leads/save-bulk', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const ids = ((req.body as { businessIds?: string[] })?.businessIds ?? []).slice(0, 100);
    let created = 0;
    let existing = 0;
    for (const businessId of ids) {
      const visible = await prisma.searchResult.count({ where: { businessId, search: { orgId: ctx.orgId } } });
      if (!visible) continue;
      const result = await saveLead({ orgId: ctx.orgId, userId: ctx.user.id, businessId });
      if (result.created) created += 1;
      else existing += 1;
    }
    return ok(reply, { created, existing, requested: ids.length });
  });

  app.get('/api/map/pins', async (req, reply) => {
    const ctx = await requireOrg(req);
    const query = req.query as Record<string, string | undefined>;
    const pins = await getMapPins(ctx.orgId, {
      signal: query.signal,
      minScore: query.minScore ? Number(query.minScore) : undefined,
      websiteStatus: query.websiteStatus,
    });
    return ok(reply, { pins, count: pins.length });
  });

  app.get('/api/map/config', async (req, reply) => {
    await requireOrg(req);
    return ok(reply, {
      provider: process.env.GOOGLE_MAPS_API_KEY ? 'google' : 'openstreetmap',
      tileUrl: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; OpenStreetMap contributors',
      googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY ? null : null,
    });
  });
}
