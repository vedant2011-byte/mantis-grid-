import type { FastifyInstance } from 'fastify';
import { savedLeadUpdateSchema, contactInputSchema, contactUpdateSchema } from '@grid/shared';
import { prisma, json, parseJson, listLeads, getDashboard, writeAudit } from '@grid/core';
import { ApiError, ok, pageParams, parseBody, requireOrg } from '../http.js';
import { leadTags, moveLead } from '@grid/core';

/** A business is visible to a workspace once it was discovered by it or saved as a lead. */
async function assertBusinessVisible(orgId: string, businessId: string) {
  const [discovered, saved] = await Promise.all([
    prisma.searchResult.count({ where: { businessId, search: { orgId } } }),
    prisma.savedLead.count({ where: { businessId, orgId } }),
  ]);
  if (discovered === 0 && saved === 0) throw new ApiError(404, 'Business not found in this workspace');
}

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/api/dashboard', async (req, reply) => {
    const ctx = await requireOrg(req);
    const data = await getDashboard(ctx.orgId);
    return ok(reply, { ...data, role: ctx.role, orgName: ctx.org.name });
  });

  app.get('/api/leads', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { page, pageSize, query } = pageParams(req);
    const result = await listLeads({
      orgId: ctx.orgId,
      page,
      pageSize,
      stageKey: query.stage,
      minScore: query.minScore ? Number(query.minScore) : undefined,
      q: query.q,
    });
    return ok(reply, {
      total: result.total,
      page,
      pageSize,
      leads: result.rows.map((lead) => ({
        id: lead.id,
        businessId: lead.businessId,
        name: lead.business.name,
        industry: lead.business.industry,
        city: lead.business.city,
        website: lead.business.website,
        websiteStatus: lead.business.websiteStatus,
        phone: lead.business.phone,
        email: lead.business.email,
        score: lead.score,
        stage: lead.stage.name,
        stageKey: lead.stage.key,
        tags: leadTags(lead.tags),
        notes: lead.notes,
        valueInPaise: lead.valueInPaise,
        lastActivityAt: lead.lastActivityAt,
        signals: lead.business.signals.map((s) => s.type),
        contacts: lead.business.contacts.map((c) => ({
          id: c.id,
          name: c.name,
          role: c.role,
          email: c.email,
          emailStatus: c.emailStatus,
          phone: c.phone,
        })),
      })),
    });
  });

  app.get('/api/leads/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const lead = await prisma.savedLead.findFirst({
      where: { id, orgId: ctx.orgId },
      include: {
        business: { include: { signals: true, contacts: { where: { OR: [{ orgId: ctx.orgId }, { orgId: null }] } }, analyses: { orderBy: { createdAt: 'desc' }, take: 1 } } },
        stage: true,
        pipeline: { include: { stages: { orderBy: { sortOrder: 'asc' } } } },
        activities: { orderBy: { createdAt: 'desc' }, take: 40 },
        tasks: { orderBy: { dueAt: 'asc' } },
      },
    });
    if (!lead) throw new ApiError(404, 'Lead not found');
    const scores = await prisma.leadScore.findMany({ where: { businessId: lead.businessId }, orderBy: { createdAt: 'desc' }, take: 3 });
    const members = await prisma.membership.findMany({ where: { orgId: ctx.orgId }, include: { user: { select: { id: true, name: true } } } });

    return ok(reply, {
      id: lead.id,
      businessId: lead.businessId,
      name: lead.business.name,
      industry: lead.business.industry,
      category: lead.business.category,
      address: lead.business.address,
      city: lead.business.city,
      state: lead.business.state,
      country: lead.business.country,
      website: lead.business.website,
      websiteStatus: lead.business.websiteStatus,
      phone: lead.business.phone,
      email: lead.business.email,
      rating: lead.business.rating,
      reviewCount: lead.business.reviewCount,
      lat: lead.business.lat,
      lng: lead.business.lng,
      source: lead.business.source,
      lastVerifiedAt: lead.business.lastVerifiedAt,
      score: lead.score,
      scoreHistory: scores.map((s) => ({ score: s.score, category: s.category, components: parseJson(s.components, {}), reasoning: parseJson(s.reasoning, []), confidence: s.confidence, at: s.createdAt })),
      stage: { id: lead.stage.id, key: lead.stage.key, name: lead.stage.name, color: lead.stage.color },
      stages: lead.pipeline.stages.map((s) => ({ id: s.id, key: s.key, name: s.name, color: s.color })),
      tags: leadTags(lead.tags),
      notes: lead.notes,
      valueInPaise: lead.valueInPaise,
      ownerId: lead.ownerId,
      members: members.map((m) => ({ id: m.user.id, name: m.user.name, membershipId: m.id })),
      signals: lead.business.signals.map((s) => ({ ...s, evidence: parseJson(s.evidence, {}) })),
      contacts: lead.business.contacts,
      analysis: lead.business.analyses[0]
        ? {
            ...lead.business.analyses[0],
            issues: parseJson(lead.business.analyses[0].issues, []),
            evidence: parseJson(lead.business.analyses[0].evidence, []),
            technologies: parseJson(lead.business.analyses[0].technologies, []),
          }
        : null,
      activities: lead.activities.map((a) => ({ id: a.id, type: a.type, body: a.body, at: a.createdAt, meta: parseJson(a.meta, {}) })),
      tasks: lead.tasks.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt, status: t.status, priority: t.priority })),
      createdAt: lead.createdAt,
    });
  });

  app.patch('/api/leads/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const body = parseBody(savedLeadUpdateSchema, req.body);
    const existing = await prisma.savedLead.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!existing) throw new ApiError(404, 'Lead not found');
    if (body.stageKey) await moveLead({ orgId: ctx.orgId, userId: ctx.user.id, savedLeadId: id, stageKey: body.stageKey });
    if (body.ownerId !== undefined) {
      if (body.ownerId) {
        const membership = await prisma.membership.findUnique({ where: { orgId_userId: { orgId: ctx.orgId, userId: body.ownerId } } });
        if (!membership) throw new ApiError(422, 'That user is not a member of this workspace');
      }
      await prisma.savedLead.update({ where: { id }, data: { ownerId: body.ownerId } });
      await prisma.leadActivity.create({ data: { orgId: ctx.orgId, savedLeadId: id, userId: ctx.user.id, type: 'OWNER_CHANGED', body: 'Owner updated.' } });
    }
    if (body.tags) {
      await prisma.savedLead.update({ where: { id }, data: { tags: json(body.tags) } });
    }
    if (body.notes !== undefined) {
      await prisma.savedLead.update({ where: { id }, data: { notes: body.notes } });
      await prisma.leadActivity.create({ data: { orgId: ctx.orgId, savedLeadId: id, userId: ctx.user.id, type: 'NOTE', body: body.notes.slice(0, 4000) } });
    }
    if (body.valueInPaise !== undefined) {
      await prisma.savedLead.update({ where: { id }, data: { valueInPaise: body.valueInPaise } });
    }
    const updated = await prisma.savedLead.findUnique({ where: { id }, include: { stage: true } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEAD_UPDATED', entity: 'saved_lead', entityId: id, meta: body });
    return ok(reply, { id: updated!.id, stage: updated!.stage.name, tags: leadTags(updated!.tags), notes: updated!.notes });
  });

  app.delete('/api/leads/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const lead = await prisma.savedLead.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!lead) throw new ApiError(404, 'Lead not found');
    await prisma.savedLead.delete({ where: { id } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEAD_DELETED', entity: 'saved_lead', entityId: id });
    return ok(reply, { deleted: true });
  });

  app.post('/api/leads/:id/activities', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const { type, body } = (req.body ?? {}) as { type?: string; body?: string };
    if (!body || body.trim().length < 1) throw new ApiError(422, 'Activity text is required');
    const lead = await prisma.savedLead.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!lead) throw new ApiError(404, 'Lead not found');
    const activity = await prisma.leadActivity.create({
      data: {
        orgId: ctx.orgId,
        savedLeadId: id,
        userId: ctx.user.id,
        type: (type ?? 'NOTE').toUpperCase().slice(0, 30),
        body: body.slice(0, 4000),
      },
    });
    await prisma.savedLead.update({ where: { id }, data: { lastActivityAt: new Date() } });
    return ok(reply, { id: activity.id }, 201);
  });

  app.post('/api/leads/:id/tasks', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const { title, dueAt, priority } = (req.body ?? {}) as { title?: string; dueAt?: string; priority?: string };
    if (!title) throw new ApiError(422, 'A task title is required');
    const lead = await prisma.savedLead.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!lead) throw new ApiError(404, 'Lead not found');
    const task = await prisma.task.create({
      data: {
        orgId: ctx.orgId,
        savedLeadId: id,
        assigneeId: ctx.user.id,
        title: title.slice(0, 160),
        dueAt: dueAt ? new Date(dueAt) : null,
        priority: ['LOW', 'NORMAL', 'HIGH'].includes(priority ?? '') ? priority! : 'NORMAL',
      },
    });
    return ok(reply, task, 201);
  });

  app.get('/api/tasks', async (req, reply) => {
    const ctx = await requireOrg(req);
    const tasks = await prisma.task.findMany({
      where: { orgId: ctx.orgId },
      include: { savedLead: { include: { business: { select: { name: true, id: true } } } } },
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
      take: 100,
    });
    return ok(reply, {
      tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        dueAt: t.dueAt,
        business: t.savedLead?.business.name ?? null,
        businessId: t.savedLead?.business.id ?? null,
        savedLeadId: t.savedLeadId,
      })),
    });
  });

  app.patch('/api/tasks/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const status = String((req.body as { status?: string })?.status ?? '');
    if (!['OPEN', 'DONE'].includes(status)) throw new ApiError(422, 'Status must be OPEN or DONE');
    const task = await prisma.task.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!task) throw new ApiError(404, 'Task not found');
    const updated = await prisma.task.update({ where: { id }, data: { status, completedAt: status === 'DONE' ? new Date() : null } });
    return ok(reply, updated);
  });

  app.get('/api/pipeline', async (req, reply) => {
    const ctx = await requireOrg(req);
    const pipeline = await prisma.pipeline.findFirst({
      where: { orgId: ctx.orgId },
      include: {
        stages: { orderBy: { sortOrder: 'asc' }, include: { leads: { include: { business: true } } } },
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (!pipeline) return ok(reply, { stages: [] });
    return ok(reply, {
      id: pipeline.id,
      name: pipeline.name,
      stages: pipeline.stages.map((stage) => ({
        id: stage.id,
        key: stage.key,
        name: stage.name,
        color: stage.color,
        leads: stage.leads.map((lead) => ({
          id: lead.id,
          businessId: lead.businessId,
          name: lead.business.name,
          city: lead.business.city,
          score: lead.score,
          valueInPaise: lead.valueInPaise,
          tags: leadTags(lead.tags),
          lastActivityAt: lead.lastActivityAt,
          website: lead.business.website,
        })),
      })),
    });
  });

  app.post('/api/pipeline/stages', async (req, reply) => {
    const ctx = await requireOrg(req, 'ADMIN');
    const { name, color } = (req.body ?? {}) as { name?: string; color?: string };
    if (!name) throw new ApiError(422, 'Stage name is required');
    const pipeline = await prisma.pipeline.findFirst({ where: { orgId: ctx.orgId }, include: { stages: true } });
    if (!pipeline) throw new ApiError(404, 'No pipeline');
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40);
    if (pipeline.stages.some((s) => s.key === key)) throw new ApiError(409, 'A stage with that name already exists');
    const stage = await prisma.pipelineStage.create({
      data: { pipelineId: pipeline.id, name: name.slice(0, 60), key, color: color ?? 'slate', sortOrder: pipeline.stages.length },
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'STAGE_CREATED', entity: 'pipeline_stage', entityId: stage.id });
    return ok(reply, stage, 201);
  });

  app.get('/api/contacts', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { page, pageSize, query } = pageParams(req);
    // Tenant scope is always its own AND clause. (A spread `OR` used to overwrite it,
    // which let a search query return contacts another workspace had added.)
    const where = {
      business: {
        savedLeads: { some: { orgId: ctx.orgId } },
        ...(query.businessId ? { id: query.businessId } : {}),
      },
      AND: [
        { OR: [{ orgId: ctx.orgId }, { orgId: null }] },
        ...(query.q
          ? [{ OR: [{ name: { contains: query.q } }, { email: { contains: query.q } }, { phone: { contains: query.q } }] }]
          : []),
      ],
    };
    const [rows, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        include: { business: { select: { id: true, name: true, city: true } } },
        orderBy: [{ confidence: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.contact.count({ where }),
    ]);
    return ok(reply, {
      total,
      page,
      pageSize,
      contacts: rows.map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        email: c.email,
        emailStatus: c.emailStatus,
        phone: c.phone,
        source: c.source,
        sourceUrl: c.sourceUrl,
        confidence: c.confidence,
        lastVerifiedAt: c.lastVerifiedAt,
        editable: c.orgId === ctx.orgId,
        business: c.business,
      })),
    });
  });

  app.post('/api/contacts', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(contactInputSchema, req.body);
    await assertBusinessVisible(ctx.orgId, body.businessId);
    const contact = await prisma.contact.create({
      data: {
        businessId: body.businessId,
        orgId: ctx.orgId,
        name: body.name ?? null,
        role: body.role ?? null,
        email: body.email ? body.email.toLowerCase() : null,
        // Syntax checked by the schema only; it is not an inbox verification.
        emailStatus: body.email ? 'SYNTAX_VALID' : 'UNVERIFIED',
        phone: body.phone ?? null,
        source: 'MANUAL',
        confidence: 1,
      },
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CONTACT_CREATED', entity: 'contact', entityId: contact.id, meta: { businessId: body.businessId } });
    return ok(reply, {
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.email,
      emailStatus: contact.emailStatus,
      phone: contact.phone,
      source: contact.source,
      confidence: contact.confidence,
    }, 201);
  });

  app.patch('/api/contacts/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const body = parseBody(contactUpdateSchema, req.body);
    const existing = await prisma.contact.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!existing) throw new ApiError(404, 'Contact not found');
    const email = body.email === undefined ? undefined : body.email ? body.email.toLowerCase() : null;
    const updated = await prisma.contact.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name || null } : {}),
        ...(body.role !== undefined ? { role: body.role || null } : {}),
        ...(email !== undefined ? { email, emailStatus: email ? 'SYNTAX_VALID' : 'UNVERIFIED' } : {}),
        ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
      },
    });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CONTACT_UPDATED', entity: 'contact', entityId: id });
    return ok(reply, { id: updated.id, name: updated.name, role: updated.role, email: updated.email, emailStatus: updated.emailStatus, phone: updated.phone });
  });

  app.delete('/api/contacts/:id', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    // Only a contact this workspace added may be removed; provider-sourced rows stay.
    const existing = await prisma.contact.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!existing) throw new ApiError(404, 'Contact not found');
    await prisma.contact.delete({ where: { id } });
    await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'CONTACT_DELETED', entity: 'contact', entityId: id });
    return ok(reply, { deleted: true });
  });

  /** Bulk CRM operations. Every id is resolved inside the workspace before anything changes. */
  app.post('/api/leads/bulk', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = (req.body ?? {}) as {
      ids?: unknown;
      action?: string;
      stageKey?: string;
      ownerId?: string | null;
      tags?: string[];
    };
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.filter((value): value is string => typeof value === 'string' && value.length > 0))].slice(0, 200)
      : [];
    if (ids.length === 0) throw new ApiError(422, 'Select at least one lead', 'NO_LEADS');
    const owned = await prisma.savedLead.findMany({ where: { id: { in: ids }, orgId: ctx.orgId }, select: { id: true, tags: true } });
    if (owned.length === 0) throw new ApiError(404, 'None of those leads belong to this workspace', 'NO_LEADS');
    const ownedIds = owned.map((lead) => lead.id);
    const skipped = ids.length - ownedIds.length;
    const action = body.action ?? '';

    if (action === 'stage') {
      const pipeline = await prisma.pipeline.findFirst({ where: { orgId: ctx.orgId }, include: { stages: true } });
      const stage = pipeline?.stages.find((s) => s.key === body.stageKey);
      if (!stage) throw new ApiError(422, 'Pick a stage that exists in this pipeline', 'UNKNOWN_STAGE');
      await prisma.$transaction(async (tx) => {
        await tx.savedLead.updateMany({ where: { id: { in: ownedIds }, orgId: ctx.orgId }, data: { stageId: stage.id } });
        for (const id of ownedIds) {
          await tx.leadActivity.create({
            data: {
              orgId: ctx.orgId,
              savedLeadId: id,
              userId: ctx.user.id,
              type: 'STAGE_CHANGED',
              body: `Moved to ${stage.name} in a bulk update.`,
              meta: json({ to: stage.key, bulk: true }),
            },
          });
        }
      });
      await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEADS_BULK_STAGE', entity: 'saved_lead', meta: { count: ownedIds.length, stage: stage.key } });
      return ok(reply, { updated: ownedIds.length, skipped, stage: stage.name });
    }

    if (action === 'owner') {
      const ownerId = body.ownerId === undefined ? undefined : body.ownerId;
      if (ownerId === undefined) throw new ApiError(422, 'Choose an owner or clear it explicitly', 'NO_OWNER');
      if (ownerId) {
        const membership = await prisma.membership.findUnique({ where: { orgId_userId: { orgId: ctx.orgId, userId: ownerId } } });
        if (!membership) throw new ApiError(422, 'That user is not a member of this workspace', 'NOT_A_MEMBER');
      }
      await prisma.$transaction(async (tx) => {
        await tx.savedLead.updateMany({ where: { id: { in: ownedIds }, orgId: ctx.orgId }, data: { ownerId: ownerId || null } });
        for (const id of ownedIds) {
          await tx.leadActivity.create({
            data: {
              orgId: ctx.orgId,
              savedLeadId: id,
              userId: ctx.user.id,
              type: 'OWNER_CHANGED',
              body: ownerId ? 'Owner reassigned in a bulk update.' : 'Owner cleared in a bulk update.',
            },
          });
        }
      });
      await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEADS_BULK_OWNER', entity: 'saved_lead', meta: { count: ownedIds.length, ownerId: ownerId ?? null } });
      return ok(reply, { updated: ownedIds.length, skipped });
    }

    if (action === 'tag') {
      const incoming = (body.tags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 20);
      if (incoming.length === 0) throw new ApiError(422, 'Provide at least one tag', 'NO_TAGS');
      for (const lead of owned) {
        const merged = [...new Set([...leadTags(lead.tags), ...incoming])].slice(0, 20);
        await prisma.savedLead.update({ where: { id: lead.id }, data: { tags: json(merged) } });
      }
      await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEADS_BULK_TAG', entity: 'saved_lead', meta: { count: ownedIds.length, tags: incoming } });
      return ok(reply, { updated: ownedIds.length, skipped, tags: incoming });
    }

    if (action === 'delete') {
      const deleted = await prisma.savedLead.deleteMany({ where: { id: { in: ownedIds }, orgId: ctx.orgId } });
      await writeAudit({ orgId: ctx.orgId, userId: ctx.user.id, action: 'LEADS_BULK_DELETED', entity: 'saved_lead', meta: { count: deleted.count } });
      return ok(reply, { deleted: deleted.count, skipped });
    }

    throw new ApiError(422, 'action must be one of stage, owner, tag or delete', 'UNKNOWN_ACTION');
  });

  app.get('/api/notifications', async (req, reply) => {
    const ctx = await requireOrg(req);
    const notifications = await prisma.notification.findMany({
      where: { orgId: ctx.orgId, OR: [{ userId: ctx.user.id }, { userId: null }] },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return ok(reply, { notifications });
  });

  app.post('/api/notifications/read', async (req, reply) => {
    const ctx = await requireOrg(req);
    await prisma.notification.updateMany({
      where: { orgId: ctx.orgId, readAt: null, OR: [{ userId: ctx.user.id }, { userId: null }] },
      data: { readAt: new Date() },
    });
    return ok(reply, { read: true });
  });
}
