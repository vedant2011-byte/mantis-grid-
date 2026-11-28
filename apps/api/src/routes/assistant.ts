import type { FastifyInstance } from 'fastify';
import { pitchRequestSchema } from '@grid/shared';
import { prisma, runAssistant, generatePitch, parseJson } from '@grid/core';
import { ApiError, ok, requireOrg, parseBody } from '../http.js';

export async function assistantRoutes(app: FastifyInstance) {
  app.get('/api/assistant/conversations', async (req, reply) => {
    const ctx = await requireOrg(req);
    const conversations = await prisma.conversation.findMany({
      where: { orgId: ctx.orgId, userId: ctx.user.id },
      orderBy: { updatedAt: 'desc' },
      take: 30,
      include: { _count: { select: { messages: true } } },
    });
    return ok(reply, {
      conversations: conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, messages: c._count.messages })),
      aiConfigured: !!process.env.GEMINI_API_KEY,
    });
  });

  app.post('/api/assistant/conversations', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const conversation = await prisma.conversation.create({
      data: { orgId: ctx.orgId, userId: ctx.user.id, title: 'New conversation' },
    });
    return ok(reply, conversation, 201);
  });

  app.get('/api/assistant/conversations/:id', async (req, reply) => {
    const ctx = await requireOrg(req);
    const { id } = req.params as { id: string };
    const conversation = await prisma.conversation.findFirst({
      where: { id, orgId: ctx.orgId },
      include: { messages: { orderBy: { createdAt: 'asc' } }, runs: { orderBy: { createdAt: 'desc' }, take: 5, include: { tools: true } } },
    });
    if (!conversation) throw new ApiError(404, 'Conversation not found');
    return ok(reply, {
      id: conversation.id,
      title: conversation.title,
      messages: conversation.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        toolCalls: parseJson<{ tool: string; status: string }[]>(m.toolCalls, []),
        createdAt: m.createdAt,
      })),
      runs: conversation.runs.map((r) => ({
        id: r.id,
        model: r.model,
        status: r.status,
        latencyMs: r.latencyMs,
        tools: r.tools.map((t) => ({ id: t.id, tool: t.tool, status: t.status, args: parseJson(t.args, {}), at: t.createdAt })),
      })),
    });
  });

  app.post('/api/assistant/conversations/:id/messages', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const { id } = req.params as { id: string };
    const message = String((req.body as { message?: string })?.message ?? '').trim();
    if (message.length < 2) throw new ApiError(422, 'Write a message first');
    if (message.length > 4000) throw new ApiError(422, 'Message is too long');
    const conversation = await prisma.conversation.findFirst({ where: { id, orgId: ctx.orgId } });
    if (!conversation) throw new ApiError(404, 'Conversation not found');
    const account = await prisma.creditAccount.findUnique({ where: { orgId: ctx.orgId } });
    if ((account?.balance ?? 0) <= 0) {
      throw new ApiError(402, 'No credits remaining. The assistant cannot run operations until the workspace is topped up.', 'INSUFFICIENT_CREDITS');
    }
    const result = await runAssistant({
      ctx: { orgId: ctx.orgId, userId: ctx.user.id, role: ctx.role },
      conversationId: id,
      message,
    });
    return ok(reply, result);
  });

  app.post('/api/pitch', async (req, reply) => {
    const ctx = await requireOrg(req, 'MEMBER');
    const body = parseBody(pitchRequestSchema, req.body);
    if (!body.businessId) throw new ApiError(422, 'businessId is required');
    const visible = await prisma.searchResult.count({ where: { businessId: body.businessId, search: { orgId: ctx.orgId } } });
    const saved = await prisma.savedLead.count({ where: { businessId: body.businessId, orgId: ctx.orgId } });
    if (!visible && !saved) throw new ApiError(403, 'That business is not in this workspace');
    const pitch = await generatePitch({
      orgId: ctx.orgId,
      businessId: body.businessId,
      channel: body.channel,
      tone: body.tone,
      extraContext: body.extraContext,
      userId: ctx.user.id,
    });
    return ok(reply, pitch);
  });
}
