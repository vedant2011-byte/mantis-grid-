import type { FastifyInstance } from 'fastify';
import { prisma, buildLeadRows, serialiseRows, importLeads, ImportError } from '@grid/core';
import { ApiError, ok, parseBody, requireOrg } from '../http.js';

const IMPORT_BODY_LIMIT = 12 * 1024 * 1024;

export async function fileRoutes(app: FastifyInstance) {
  app.post('/api/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(
      (await import('zod')).z.object({
        filename: (await import('zod')).z.string().min(1).max(200),
        base64: (await import('zod')).z.string().min(10),
      }),
      req.body,
    );
    try {
      const result = await importLeads({ orgId: ctx.orgId, userId: ctx.user.id, filename: body.filename, base64: body.base64 });
      return ok(reply, result, 201);
    } catch (error) {
      // A rejected file is the caller's mistake, not a server fault.
      if (error instanceof ImportError) throw new ApiError(422, error.message, error.code);
      throw error;
    }
  });

  app.get('/api/import/jobs', async (req, reply) => {
    const ctx = await requireOrg(req);
    const jobs = await prisma.importJob.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' }, take: 20 });
    return ok(reply, {
      jobs: jobs.map((j) => ({
        id: j.id,
        filename: j.filename,
        status: j.status,
        totalRows: j.totalRows,
        imported: j.imported,
        skipped: j.skipped,
        errors: JSON.parse(j.errors || '[]'),
        createdAt: j.createdAt,
      })),
    });
  });

  app.get('/api/export', async (req, reply) => {
    const ctx = await requireOrg(req);
    const query = req.query as Record<string, string | undefined>;
    const format = query.format === 'xlsx' ? 'xlsx' : 'csv';
    if (query.searchId) {
      const search = await prisma.search.findFirst({ where: { id: query.searchId, orgId: ctx.orgId } });
      if (!search) throw new ApiError(404, 'Search not found');
    }
    const ids = query.ids ? query.ids.split(',').filter(Boolean).slice(0, 1000) : undefined;
    if (ids) {
      const owned = await prisma.savedLead.count({ where: { orgId: ctx.orgId, id: { in: ids } } });
      if (owned !== ids.length) throw new ApiError(403, 'Some of those leads are not in this workspace');
    }
    const rows = await buildLeadRows(ctx.orgId, { savedLeadIds: ids, searchId: query.searchId });
    if (rows.length === 0) throw new ApiError(404, 'Nothing to export with those filters');
    const file = serialiseRows(rows, format);
    reply
      .header('Content-Type', file.mime)
      .header('Content-Disposition', `attachment; filename="mantis-grid-leads-${new Date().toISOString().slice(0, 10)}.${file.extension}"`)
      .header('Cache-Control', 'private, no-store');
    return reply.send(file.buffer);
  });
}
