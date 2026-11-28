import type { FastifyInstance } from 'fastify';
import {
  prisma,
  getAdminOverview,
  providerHealth,
  writeAudit,
  grantCredits,
  refundTransaction,
  discoveryProviders,
  parseJson,
} from '@grid/core';
import { ApiError, getAdmin, ok, pageParams, requireOrg } from '../http.js';

export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/overview', async (req, reply) => {
    await getAdmin(req);
    return ok(reply, await getAdminOverview());
  });

  app.get('/api/admin/users', async (req, reply) => {
    await getAdmin(req);
    const { page, pageSize, query } = pageParams(req);
    const where = query.q ? { OR: [{ email: { contains: query.q } }, { name: { contains: query.q } }] } : {};
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { memberships: { include: { org: { select: { id: true, name: true } } } } },
      }),
      prisma.user.count({ where }),
    ]);
    return ok(reply, {
      total,
      page,
      pageSize,
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        isAdmin: u.isAdmin,
        emailVerifiedAt: u.emailVerifiedAt,
        suspendedAt: u.suspendedAt,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
        organizations: u.memberships.map((m) => ({ id: m.orgId, name: m.org.name, role: m.role })),
      })),
    });
  });

  app.patch('/api/admin/users/:id', async (req, reply) => {
    const admin = await getAdmin(req);
    const { id } = req.params as { id: string };
    const { suspended, isAdmin } = (req.body ?? {}) as { suspended?: boolean; isAdmin?: boolean };
    if (id === admin.id && (suspended === true || isAdmin === false)) {
      throw new ApiError(400, 'You cannot suspend or demote your own admin account');
    }
    const user = await prisma.user.update({
      where: { id },
      data: {
        ...(typeof suspended === 'boolean' ? { suspendedAt: suspended ? new Date() : null } : {}),
        ...(typeof isAdmin === 'boolean' ? { isAdmin } : {}),
      },
    });
    if (suspended === true) await prisma.session.deleteMany({ where: { userId: id } });
    await writeAudit({ userId: admin.id, action: 'ADMIN_USER_UPDATED', entity: 'user', entityId: id, meta: { suspended, isAdmin } });
    return ok(reply, { id: user.id, suspendedAt: user.suspendedAt, isAdmin: user.isAdmin });
  });

  app.get('/api/admin/organizations', async (req, reply) => {
    await getAdmin(req);
    const { page, pageSize } = pageParams(req);
    const [orgs, total] = await Promise.all([
      prisma.organization.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { creditAccount: true, _count: { select: { memberships: true, searches: true, savedLeads: true } }, subscription: true },
      }),
      prisma.organization.count(),
    ]);
    return ok(reply, {
      total,
      page,
      pageSize,
      organizations: orgs.map((o) => ({
        id: o.id,
        name: o.name,
        slug: o.slug,
        planSlug: o.planSlug,
        balance: o.creditAccount?.balance ?? 0,
        suspendedAt: o.suspendedAt,
        createdAt: o.createdAt,
        members: o._count.memberships,
        searches: o._count.searches,
        savedLeads: o._count.savedLeads,
        subscription: o.subscription ? { status: o.subscription.status, plan: o.subscription.planSlug } : null,
      })),
    });
  });

  app.patch('/api/admin/organizations/:id', async (req, reply) => {
    const admin = await getAdmin(req);
    const { id } = req.params as { id: string };
    const { suspended } = (req.body ?? {}) as { suspended?: boolean };
    if (typeof suspended !== 'boolean') throw new ApiError(422, 'suspended boolean required');
    const org = await prisma.organization.update({ where: { id }, data: { suspendedAt: suspended ? new Date() : null } });
    await writeAudit({ orgId: id, userId: admin.id, action: 'ADMIN_ORG_UPDATED', entity: 'organization', entityId: id, meta: { suspended } });
    return ok(reply, { id: org.id, suspendedAt: org.suspendedAt });
  });

  app.post('/api/admin/credits', async (req, reply) => {
    const admin = await getAdmin(req);
    const { orgId, amount, note } = (req.body ?? {}) as { orgId?: string; amount?: number; note?: string };
    if (!orgId || !Number.isInteger(amount) || !amount) throw new ApiError(422, 'orgId and a non-zero integer amount are required');
    const org = await prisma.organization.findUnique({ where: { id: orgId } });
    if (!org) throw new ApiError(404, 'Organization not found');
    const result =
      amount > 0
        ? await grantCredits({ orgId, userId: admin.id, operation: 'ADMIN_ADJUSTMENT', amount, type: 'ADJUSTMENT', note: note ?? 'Admin credit grant' })
        : await grantCredits({ orgId, userId: admin.id, operation: 'ADMIN_ADJUSTMENT', amount: Math.abs(amount), type: 'ADJUSTMENT', note: note ?? 'Admin credit correction' });
    await writeAudit({ orgId, userId: admin.id, action: 'ADMIN_CREDITS_ADJUSTED', entity: 'credit_account', entityId: orgId, meta: { amount, note } });
    return ok(reply, { balance: result.balance, transactionId: result.transaction.id });
  });

  app.post('/api/admin/refunds/:transactionId', async (req, reply) => {
    const admin = await getAdmin(req);
    const { transactionId } = req.params as { transactionId: string };
    const reason = String((req.body as { reason?: string })?.reason ?? 'Admin refund');
    const result = await refundTransaction({ transactionId, reason, userId: admin.id });
    await writeAudit({ userId: admin.id, action: 'ADMIN_REFUND', entity: 'credit_transaction', entityId: transactionId, meta: { reason } });
    return ok(reply, { balance: result.balance });
  });

  app.get('/api/admin/jobs', async (req, reply) => {
    await getAdmin(req);
    const jobs = await prisma.job.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    return ok(reply, {
      jobs: jobs.map((j) => ({
        id: j.id,
        type: j.type,
        status: j.status,
        progress: j.progress,
        stage: j.stage,
        attempts: j.attempts,
        lastError: j.lastError,
        orgId: j.orgId,
        createdAt: j.createdAt,
        updatedAt: j.updatedAt,
      })),
    });
  });

  app.post('/api/admin/jobs/:id/retry', async (req, reply) => {
    const admin = await getAdmin(req);
    const { id } = req.params as { id: string };
    const job = await prisma.job.findUnique({ where: { id } });
    if (!job) throw new ApiError(404, 'Job not found');
    if (['RUNNING', 'QUEUED'].includes(job.status)) throw new ApiError(409, 'Job is already active');
    const updated = await prisma.job.update({
      where: { id },
      data: { status: 'QUEUED', attempts: 0, runAt: new Date(), lastError: null, stage: 'requeued', lockedAt: null, lockedBy: null },
    });
    await writeAudit({ userId: admin.id, action: 'ADMIN_JOB_RETRIED', entity: 'job', entityId: id, meta: { type: job.type } });
    return ok(reply, { id: updated.id, status: updated.status });
  });

  app.get('/api/admin/providers', async (req, reply) => {
    await getAdmin(req);
    const health = await Promise.all(
      discoveryProviders().map(async (provider) => ({
        id: provider.id,
        label: provider.label,
        configured: provider.isConfigured(),
        health: provider.isConfigured() ? await provider.healthCheck() : { ok: false, detail: 'Not configured' },
      })),
    );
    return ok(reply, { providers: providerHealth(), discovery: health });
  });

  app.get('/api/admin/flags', async (req, reply) => {
    await getAdmin(req);
    const flags = await prisma.featureFlag.findMany({ orderBy: { key: 'asc' } });
    return ok(reply, { flags });
  });

  app.patch('/api/admin/flags/:key', async (req, reply) => {
    const admin = await getAdmin(req);
    const { key } = req.params as { key: string };
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    if (typeof enabled !== 'boolean') throw new ApiError(422, 'enabled boolean required');
    const flag = await prisma.featureFlag.update({ where: { key }, data: { enabled } });
    await writeAudit({ userId: admin.id, action: 'ADMIN_FLAG_UPDATED', entity: 'feature_flag', entityId: key, meta: { enabled } });
    return ok(reply, flag);
  });

  app.get('/api/admin/plans', async (req, reply) => {
    await getAdmin(req);
    const plans = await prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } });
    return ok(reply, {
      plans: plans.map((p) => ({
        slug: p.slug,
        name: p.name,
        priceInPaise: p.priceInPaise,
        credits: p.credits,
        isActive: p.isActive,
        features: parseJson<string[]>(p.features, []),
      })),
    });
  });

  app.patch('/api/admin/plans/:slug', async (req, reply) => {
    const admin = await getAdmin(req);
    const { slug } = req.params as { slug: string };
    const body = (req.body ?? {}) as { priceInPaise?: number; credits?: number; isActive?: boolean; name?: string; features?: string[] };
    const plan = await prisma.plan.update({
      where: { slug },
      data: {
        ...(typeof body.priceInPaise === 'number' ? { priceInPaise: Math.max(0, Math.round(body.priceInPaise)) } : {}),
        ...(typeof body.credits === 'number' ? { credits: Math.max(0, Math.round(body.credits)) } : {}),
        ...(typeof body.isActive === 'boolean' ? { isActive: body.isActive } : {}),
        ...(body.name ? { name: body.name.slice(0, 60) } : {}),
        ...(Array.isArray(body.features) ? { features: JSON.stringify(body.features.slice(0, 10)) } : {}),
      },
    });
    await writeAudit({ userId: admin.id, action: 'ADMIN_PLAN_UPDATED', entity: 'plan', entityId: slug, meta: body });
    return ok(reply, plan);
  });

  app.get('/api/admin/audit-logs', async (req, reply) => {
    await getAdmin(req);
    const { page, pageSize } = pageParams(req);
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: { select: { email: true } }, org: { select: { name: true } } },
      }),
      prisma.auditLog.count(),
    ]);
    return ok(reply, {
      total,
      page,
      pageSize,
      logs: logs.map((l) => ({
        id: l.id,
        action: l.action,
        entity: l.entity,
        entityId: l.entityId,
        at: l.createdAt,
        user: l.user?.email ?? 'system',
        org: l.org?.name ?? null,
        ip: l.ip,
        meta: parseJson(l.meta, {}),
      })),
    });
  });

  app.get('/api/admin/org-detail/:id', async (req, reply) => {
    const admin = await getAdmin(req);
    const { id } = req.params as { id: string };
    const org = await requireOrg(req).catch(() => null);
    void org;
    const [organization, credit, searches, payments] = await Promise.all([
      prisma.organization.findUnique({ where: { id }, include: { memberships: { include: { user: { select: { email: true, name: true } } } } } }),
      prisma.creditAccount.findUnique({ where: { orgId: id } }),
      prisma.search.findMany({ where: { orgId: id }, orderBy: { createdAt: 'desc' }, take: 10 }),
      prisma.payment.findMany({ where: { orgId: id }, orderBy: { createdAt: 'desc' }, take: 10 }),
    ]);
    if (!organization) throw new ApiError(404, 'Organization not found');
    await writeAudit({ userId: admin.id, action: 'ADMIN_ORG_VIEWED', entity: 'organization', entityId: id });
    return ok(reply, {
      organization: { id: organization.id, name: organization.name, planSlug: organization.planSlug, createdAt: organization.createdAt, suspendedAt: organization.suspendedAt },
      members: organization.memberships.map((m) => ({ email: m.user.email, name: m.user.name, role: m.role })),
      credit: credit ? { balance: credit.balance, lifetimeUsed: credit.lifetimeUsed } : null,
      searches: searches.map((s) => ({ id: s.id, prompt: s.prompt, status: s.status, resultCount: s.resultCount, credits: s.actualCredits, createdAt: s.createdAt })),
      payments: payments.map((p) => ({ id: p.id, amountInPaise: p.amountInPaise, status: p.status, planSlug: p.planSlug, createdAt: p.createdAt })),
    });
  });
}
