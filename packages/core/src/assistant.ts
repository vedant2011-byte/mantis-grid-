import { prisma, json, parseJson } from './db.js';
import { env } from './env.js';
import { generateJson, geminiContents, AiUnavailableError } from './ai.js';
import { planSearch } from './searchService.js';
import { getBusinessProfile } from './profile.js';
import { bestStageForLead } from './crm.js';
import { generatePitch } from './pitch.js';
import { enrichBusiness } from './enrichment.js';
import { analyseWebsite } from './website.js';
import { detectSignalsFromAnalysis } from './signals.js';
import { recomputeScore } from './businesses.js';
import { chargeCredits, costOf } from './credits.js';
import { roleAtLeast, type OrgContext } from './orgAuth.js';
import type { Role } from '@grid/shared';

export type ToolContext = Pick<OrgContext, 'orgId' | 'userId' | 'role'>;
export type ToolResult = Record<string, unknown>;

const TOOL_CATALOG = [
  {
    name: 'search_businesses',
    description: 'Plan a live business discovery from a natural-language brief. Returns a validated plan, an estimated credit cost and a search id that the user must confirm in the UI before it runs.',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string', description: 'The discovery brief, e.g. "dental clinics in Pune with no website"' } },
      required: ['prompt'],
    },
  },
  {
    name: 'list_saved_leads',
    description: 'List leads saved in this workspace, optionally filtered by stage or minimum score.',
    parameters: {
      type: 'object',
      properties: {
        stageKey: { type: 'string' },
        minScore: { type: 'number' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'get_business_details',
    description: 'Fetch a business profile with signals, score and website evidence.',
    parameters: { type: 'object', properties: { businessId: { type: 'string' } }, required: ['businessId'] },
  },
  {
    name: 'explain_lead_score',
    description: 'Explain why a business scored what it scored using stored components and evidence.',
    parameters: { type: 'object', properties: { businessId: { type: 'string' } }, required: ['businessId'] },
  },
  {
    name: 'analyse_website',
    description: 'Costly: fetch and analyse the business website. Requires confirm=true because it spends credits.',
    parameters: {
      type: 'object',
      properties: { businessId: { type: 'string' }, confirm: { type: 'boolean' } },
      required: ['businessId'],
    },
  },
  {
    name: 'enrich_contacts',
    description: 'Costly: extract publicly published contacts for a business. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: { businessId: { type: 'string' }, level: { type: 'string', description: 'STANDARD or ADVANCED' }, confirm: { type: 'boolean' } },
      required: ['businessId'],
    },
  },
  {
    name: 'save_lead',
    description: 'Save a discovered business into the workspace CRM pipeline.',
    parameters: {
      type: 'object',
      properties: { businessId: { type: 'string' }, stageKey: { type: 'string' } },
      required: ['businessId'],
    },
  },
  {
    name: 'generate_pitch',
    description: 'Generate grounded outreach copy for a business.',
    parameters: {
      type: 'object',
      properties: { businessId: { type: 'string' }, channel: { type: 'string' }, tone: { type: 'string' } },
      required: ['businessId'],
    },
  },
  {
    name: 'campaign_analytics',
    description: 'Summarise campaign performance for this workspace.',
    parameters: { type: 'object', properties: { campaignId: { type: 'string' } } },
  },
  {
    name: 'update_pipeline_stage',
    description: 'Move a saved lead to another pipeline stage.',
    parameters: {
      type: 'object',
      properties: { savedLeadId: { type: 'string' }, stageKey: { type: 'string' } },
      required: ['savedLeadId', 'stageKey'],
    },
  },
  {
    name: 'create_follow_up_task',
    description: 'Create a follow-up task for a saved lead.',
    parameters: {
      type: 'object',
      properties: { savedLeadId: { type: 'string' }, title: { type: 'string' }, dueInDays: { type: 'number' } },
      required: ['savedLeadId', 'title'],
    },
  },
];

function assertWrite(ctx: ToolContext) {
  if (!roleAtLeast(ctx.role, 'MEMBER')) {
    throw new Error('Your role is read-only. Ask an admin for Member access to change records.');
  }
}

async function executeTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case 'search_businesses': {
      assertWrite(ctx);
      const prompt = String(args.prompt ?? '').slice(0, 2000);
      if (prompt.length < 3) return { error: 'A longer brief is needed.' };
      const planned = await planSearch(prompt);
      const search = await prisma.search.create({
        data: {
          orgId: ctx.orgId,
          userId: ctx.userId,
          prompt,
          spec: json(planned.spec),
          plan: json(planned.plan),
          status: 'AWAITING_CONFIRMATION',
          estimatedCredits: planned.plan.estimatedCredits,
          parserSource: planned.source,
        },
      });
      return {
        searchId: search.id,
        spec: planned.spec,
        estimatedCredits: planned.plan.estimatedCredits,
        parserSource: planned.source,
        requiresConfirmation: true,
        next: 'The plan is saved but has not run and nothing was charged. The user confirms it in the search screen.',
      };
    }
    case 'list_saved_leads': {
      const limit = Math.min(50, Number(args.limit ?? 10));
      const leads = await prisma.savedLead.findMany({
        where: {
          orgId: ctx.orgId,
          ...(args.stageKey ? { stage: { key: String(args.stageKey) } } : {}),
          ...(args.minScore ? { score: { gte: Number(args.minScore) } } : {}),
        },
        include: { business: true, stage: true },
        orderBy: [{ score: 'desc' }, { createdAt: 'desc' }],
        take: limit,
      });
      return {
        count: leads.length,
        leads: leads.map((l) => ({
          savedLeadId: l.id,
          businessId: l.businessId,
          name: l.business.name,
          city: l.business.city,
          website: l.business.website,
          score: l.score,
          stage: l.stage.name,
        })),
      };
    }
    case 'get_business_details': {
      const profile = await getBusinessProfile(String(args.businessId), ctx.orgId);
      if (!profile) return { error: 'Business not found' };
      return {
        id: profile.id,
        name: profile.name,
        industry: profile.industry,
        city: profile.city,
        website: profile.website,
        phone: profile.phone,
        websiteStatus: profile.websiteStatus,
        signals: profile.signals.map((s) => ({ type: s.type, description: s.description, confidence: s.confidence })),
        score: profile.score ? { value: profile.score.score, category: profile.score.category } : null,
        websiteAnalysis: profile.analysis
          ? { url: profile.analysis.url, reachable: profile.analysis.reachable, qualityScore: profile.analysis.qualityScore, issues: profile.analysis.issues, checkedAt: profile.analysis.createdAt }
          : null,
      };
    }
    case 'explain_lead_score': {
      const profile = await getBusinessProfile(String(args.businessId), ctx.orgId);
      if (!profile) return { error: 'Business not found' };
      if (!profile.score) return { error: 'No score has been computed for this business yet.' };
      return {
        score: profile.score.score,
        category: profile.score.category,
        components: profile.score.components,
        reasoning: profile.score.reasoning,
        confidence: profile.score.confidence,
      };
    }
    case 'analyse_website': {
      assertWrite(ctx);
      if (args.confirm !== true) {
        const profile = await getBusinessProfile(String(args.businessId), ctx.orgId);
        return {
          requiresConfirmation: true,
          estimatedCredits: costOf('WEBSITE_ANALYSIS'),
          business: profile?.name,
          message: 'Website analysis costs credits. Ask the user to confirm before calling again with confirm=true.',
        };
      }
      const profile = await getBusinessProfile(String(args.businessId), ctx.orgId);
      if (!profile?.website) return { error: 'No website on record for this business.' };
      const charge = await chargeCredits({
        orgId: ctx.orgId,
        userId: ctx.userId,
        operation: 'WEBSITE_ANALYSIS',
        amount: costOf('WEBSITE_ANALYSIS'),
        referenceId: profile.id,
        note: 'Assistant-triggered website analysis',
      });
      const result = await analyseWebsite(profile.website);
      await prisma.websiteAnalysis.create({
        data: {
          businessId: profile.id,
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
        name: profile.name,
        website: profile.website,
        rating: profile.rating,
        reviewCount: profile.reviewCount,
      });
      for (const signal of signals) {
        await prisma.businessSignal.upsert({
          where: { businessId_type: { businessId: profile.id, type: signal.type } },
          update: { description: signal.description, evidence: json(signal.evidence), confidence: signal.confidence, relevance: signal.relevance, detectedAt: new Date(), expiresAt: signal.expiresAt },
          create: { businessId: profile.id, type: signal.type, description: signal.description, evidence: json(signal.evidence), confidence: signal.confidence, relevance: signal.relevance, expiresAt: signal.expiresAt },
        });
      }
      const score = await recomputeScore({ businessId: profile.id, orgId: ctx.orgId });
      return {
        creditsCharged: Math.abs(charge.transaction.amount),
        reachable: result.reachable,
        httpStatus: result.httpStatus,
        qualityScore: result.qualityScore,
        issues: result.issues.map((i) => i.detail),
        signals: signals.map((s) => s.type),
        score: score.score,
        checkedAt: new Date().toISOString(),
      };
    }
    case 'enrich_contacts': {
      assertWrite(ctx);
      const level = args.level === 'ADVANCED' ? 'ADVANCED' : 'STANDARD';
      if (args.confirm !== true) {
        return {
          requiresConfirmation: true,
          estimatedCredits: costOf(level === 'ADVANCED' ? 'ENRICHMENT_ADVANCED' : 'ENRICHMENT_STANDARD'),
          message: 'Contact enrichment costs credits. Confirm before calling again with confirm=true.',
        };
      }
      const result = await enrichBusiness({
        orgId: ctx.orgId,
        userId: ctx.userId,
        businessId: String(args.businessId),
        level,
      });
      return {
        creditsCharged: result.creditsCharged,
        contacts: result.contacts.map((c) => ({ name: c.name, role: c.role, email: c.email, emailStatus: c.emailStatus, phone: c.phone, sourceUrl: c.sourceUrl })),
        limitation: result.limitation,
      };
    }
    case 'save_lead': {
      assertWrite(ctx);
      const business = await prisma.business.findUnique({ where: { id: String(args.businessId) } });
      if (!business) return { error: 'Business not found' };
      const existing = await prisma.savedLead.findUnique({
        where: { orgId_businessId: { orgId: ctx.orgId, businessId: business.id } },
      });
      if (existing) return { savedLeadId: existing.id, alreadySaved: true };
      const score = await prisma.leadScore.findFirst({ where: { businessId: business.id }, orderBy: { createdAt: 'desc' } });
      const { pipeline, stage } = await bestStageForLead(ctx.orgId, typeof args.stageKey === 'string' ? args.stageKey : 'new');
      if (!pipeline || !stage) return { error: 'No pipeline configured for this workspace.' };
      const lead = await prisma.savedLead.create({
        data: {
          orgId: ctx.orgId,
          businessId: business.id,
          pipelineId: pipeline.id,
          stageId: stage.id,
          ownerId: ctx.userId,
          score: score?.score ?? null,
        },
      });
      await prisma.leadActivity.create({
        data: { orgId: ctx.orgId, savedLeadId: lead.id, userId: ctx.userId, type: 'CREATED', body: 'Saved to pipeline by the assistant.' },
      });
      return { savedLeadId: lead.id, stage: stage.name, score: score?.score ?? null };
    }
    case 'generate_pitch': {
      const channel = ['EMAIL', 'WHATSAPP', 'LINKEDIN', 'CALL'].includes(String(args.channel))
        ? (String(args.channel) as 'EMAIL' | 'WHATSAPP' | 'LINKEDIN' | 'CALL')
        : 'EMAIL';
      const pitch = await generatePitch({
        orgId: ctx.orgId,
        businessId: String(args.businessId),
        channel,
        tone: 'PROFESSIONAL',
        userId: ctx.userId,
      });
      return { ...pitch };
    }
    case 'campaign_analytics': {
      const campaignId = typeof args.campaignId === 'string' ? args.campaignId : null;
      const campaigns = await prisma.campaign.findMany({
        where: { orgId: ctx.orgId, ...(campaignId ? { id: campaignId } : {}) },
        include: { recipients: true },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });
      if (campaigns.length === 0) return { campaigns: [], message: 'No campaigns exist yet.' };
      return {
        campaigns: campaigns.map((c) => {
          const sent = c.recipients.filter((r) => ['SENT', 'DELIVERED', 'REPLIED'].includes(r.status)).length;
          const delivered = c.recipients.filter((r) => ['DELIVERED', 'REPLIED'].includes(r.status)).length;
          const replied = c.recipients.filter((r) => r.status === 'REPLIED').length;
          return {
            id: c.id,
            name: c.name,
            channel: c.channel,
            status: c.status,
            recipients: c.recipients.length,
            sent,
            delivered,
            replied,
            replyRate: sent > 0 ? Number(((replied / sent) * 100).toFixed(1)) : 0,
          };
        }),
      };
    }
    case 'update_pipeline_stage': {
      assertWrite(ctx);
      const lead = await prisma.savedLead.findFirst({
        where: { id: String(args.savedLeadId), orgId: ctx.orgId },
        include: { pipeline: { include: { stages: true } } },
      });
      if (!lead) return { error: 'Saved lead not found in this workspace.' };
      const stage = lead.pipeline.stages.find((s) => s.key === String(args.stageKey));
      if (!stage) return { error: 'Unknown stage key', available: lead.pipeline.stages.map((s) => s.key) };
      await prisma.savedLead.update({ where: { id: lead.id }, data: { stageId: stage.id } });
      await prisma.leadActivity.create({
        data: { orgId: ctx.orgId, savedLeadId: lead.id, userId: ctx.userId, type: 'STAGE_CHANGED', body: `Moved to ${stage.name} by the assistant.`, meta: json({ stageKey: stage.key }) },
      });
      return { savedLeadId: lead.id, stage: stage.name };
    }
    case 'create_follow_up_task': {
      assertWrite(ctx);
      const lead = await prisma.savedLead.findFirst({ where: { id: String(args.savedLeadId), orgId: ctx.orgId } });
      if (!lead) return { error: 'Saved lead not found in this workspace.' };
      const dueInDays = Math.min(90, Math.max(1, Number(args.dueInDays ?? 3)));
      const task = await prisma.task.create({
        data: {
          orgId: ctx.orgId,
          savedLeadId: lead.id,
          assigneeId: ctx.userId,
          title: String(args.title ?? 'Follow up').slice(0, 160),
          dueAt: new Date(Date.now() + dueInDays * 86_400_000),
        },
      });
      return { taskId: task.id, dueAt: task.dueAt };
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}

const SYSTEM = `You are the Mantis Grid workspace analyst. You have tools that read and write the user's own workspace.
Rules:
- Never invent businesses, contacts, metrics or campaign results.
- Costs money: search_businesses, analyse_website, enrich_contacts. Explain the cost and wait for the user to confirm; do not set confirm=true on your own initiative.
- You cannot launch campaigns or send messages. You may draft and report only.
- Be concise. Use short paragraphs or tight bullet lists.`;

const HISTORY_LIMIT = 12;

export async function runAssistant(input: {
  ctx: ToolContext;
  conversationId: string;
  message: string;
}): Promise<{ reply: string; provider: 'gemini' | 'heuristic'; runId: string; tools: { tool: string; status: string }[] }> {
  const conversation = await prisma.conversation.findFirst({ where: { id: input.conversationId, orgId: input.ctx.orgId } });
  if (!conversation) throw new Error('Conversation not found in this workspace');

  const prior = await prisma.conversationMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_LIMIT,
  });

  await prisma.conversationMessage.create({
    data: { conversationId: conversation.id, role: 'user', content: input.message.slice(0, 8000) },
  });

  const run = await prisma.agentRun.create({
    data: { conversationId: conversation.id, orgId: input.ctx.orgId, userId: input.ctx.userId, model: env.geminiApiKey ? env.geminiModel : 'heuristic-v1' },
  });

  const executed: { tool: string; status: string }[] = [];
  const started = Date.now();
  let reply = '';
  let provider: 'gemini' | 'heuristic' = 'heuristic';
  let usage = { inputTokens: 0, outputTokens: 0 };

  try {
    if (env.geminiApiKey) {
      provider = 'gemini';
      const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = prior
        .reverse()
        .map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] }));
      contents.push({ role: 'user', parts: [{ text: input.message }] });

      for (let step = 0; step < 4; step++) {
        const turn = await geminiContents({ system: SYSTEM, contents, tools: TOOL_CATALOG });
        usage.inputTokens += turn.usage.inputTokens;
        usage.outputTokens += turn.usage.outputTokens;
        if (turn.toolCalls.length === 0) {
          reply = turn.text || 'I could not produce an answer from the workspace data.';
          break;
        }
        contents.push({ role: 'model', parts: turn.rawParts as never });
        const responses = [];
        for (const call of turn.toolCalls) {
          let result: ToolResult;
          try {
            result = await executeTool(input.ctx, call.name, call.args);
          } catch (error) {
            result = { error: error instanceof Error ? error.message : 'tool failed' };
          }
          const status = result.error ? 'FAILED' : result.requiresConfirmation ? 'AWAITING_CONFIRMATION' : 'SUCCEEDED';
          executed.push({ tool: call.name, status });
          await prisma.toolExecution.create({
            data: {
              agentRunId: run.id,
              tool: call.name,
              args: json(call.args),
              result: json(result).slice(0, 20_000),
              status,
            },
          });
          responses.push({ functionResponse: { name: call.name, response: result } });
        }
        contents.push({ role: 'user', parts: responses as never });
      }
      if (!reply) reply = 'I reached the tool-call limit for one message. Ask me to continue.';
    } else {
      reply = await heuristicAssistant(input.ctx, input.message, executed);
    }
  } catch (error) {
    if (error instanceof AiUnavailableError) {
      reply = await heuristicAssistant(input.ctx, input.message, executed);
    } else {
      reply = `I hit an error while working on that: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed beyond completed tool calls.`;
    }
  }

  await prisma.conversationMessage.create({
    data: { conversationId: conversation.id, role: 'assistant', content: reply, toolCalls: json(executed) },
  });
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: executed.some((e) => e.status === 'FAILED') ? 'PARTIAL' : 'SUCCEEDED',
      latencyMs: Date.now() - started,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      model: provider === 'gemini' ? env.geminiModel : 'heuristic-v1',
    },
  });
  await prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      updatedAt: new Date(),
      title: conversation.title === 'New conversation' ? input.message.slice(0, 60) : conversation.title,
    },
  });

  return { reply, provider, runId: run.id, tools: executed };
}

/**
 * Deterministic assistant used when no AI key exists. It routes intent to the
 * same audited tools and always discloses that no model was involved.
 */
async function heuristicAssistant(ctx: ToolContext, message: string, executed: { tool: string; status: string }[]) {
  const text = message.toLowerCase();
  const call = async (tool: string, args: Record<string, unknown>) => {
    let result: ToolResult;
    try {
      result = await executeTool(ctx, tool, args);
    } catch (error) {
      result = { error: error instanceof Error ? error.message : 'tool failed' };
    }
    const status = result.error ? 'FAILED' : result.requiresConfirmation ? 'AWAITING_CONFIRMATION' : 'SUCCEEDED';
    executed.push({ tool, status });
    return result;
  };

  const note = '\n\n_Answered by the deterministic assistant (no AI key configured). It uses the same workspace tools and charged nothing beyond listed tool costs._';

  if (/\b(find|search|discover|look for|get me)\b/.test(text)) {
    const result = await call('search_businesses', { prompt: message });
    if (result.error) return String(result.error) + note;
    const spec = result.spec as Record<string, unknown>;
    return [
      `I turned that into a plan and saved it as a draft (nothing has run or been charged yet).`,
      ``,
      `- Industry: **${spec.industry}**`,
      `- Area: **${(spec.location as { city?: string })?.city ?? (spec.location as { state?: string })?.state ?? 'not detected'}**`,
      `- Website filter: **${spec.websiteStatus}**`,
      `- Signals: **${(spec.buyingSignals as string[])?.join(', ') || 'none'}**`,
      `- Requested leads: **${spec.limit}**`,
      `- Estimated cost: **${result.estimatedCredits} credits**`,
      ``,
      `Open **Find leads** and press Run on that draft to execute it. Review the plan first if any field looks wrong.`,
    ].join('\n') + note;
  }

  if (/\b(campaign|performance|reply rate|delivered)\b/.test(text)) {
    const result = await call('campaign_analytics', {});
    const campaigns = (result.campaigns as Record<string, unknown>[]) ?? [];
    if (campaigns.length === 0) return 'There are no campaigns in this workspace yet, so there is no performance to report.' + note;
    return [
      'Campaign performance from stored events:',
      '',
      ...campaigns.map(
        (c) => `- **${c.name}** (${c.channel}, ${c.status}): ${c.recipients} recipients, ${c.sent} sent, ${c.delivered} delivered, ${c.replied} replied, reply rate ${c.replyRate}%`,
      ),
    ].join('\n') + note;
  }

  if (/\b(highest|top|best|my leads|saved)\b/.test(text)) {
    const result = await call('list_saved_leads', { limit: 10 });
    const leads = (result.leads as Record<string, unknown>[]) ?? [];
    if (leads.length === 0) return 'No leads have been saved to this workspace yet. Run a discovery search, then save the ones you want.' + note;
    return [
      'Your saved leads, ranked by score:',
      '',
      ...leads.map((l) => `- **${l.name}**${l.city ? ` (${l.city})` : ''} - score ${l.score ?? 'n/a'}, stage ${l.stage}`),
    ].join('\n') + note;
  }

  if (/\b(why|explain|score)\b/.test(text)) {
    const leads = await call('list_saved_leads', { limit: 1 });
    const first = (leads.leads as { businessId: string }[])?.[0];
    if (!first) return 'Save a lead first, then I can explain its score with the stored evidence.' + note;
    const result = await call('explain_lead_score', { businessId: first.businessId });
    if (result.error) return String(result.error) + note;
    const components = (result.components as { components: Record<string, number> })?.components ?? {};
    return [
      `Score **${result.score}** (${result.category}).`,
      '',
      ...Object.entries(components).map(([key, value]) => `- ${key}: ${value}/100`),
      '',
      ...((result.reasoning as string[]) ?? []).map((r) => `- ${r}`),
    ].join('\n') + note;
  }

  if (/\b(pitch|email|message|outreach)\b/.test(text)) {
    const leads = await call('list_saved_leads', { limit: 1 });
    const first = (leads.leads as { businessId: string; name: string }[])?.[0];
    if (!first) return 'Save a lead first and I will draft outreach from its recorded evidence.' + note;
    const result = await call('generate_pitch', { businessId: first.businessId, channel: 'EMAIL' });
    return `Draft for **${first.name}** (${result.provider}):\n\n**${result.subject}**\n\n${result.body}` + (result.limitation ? `\n\n_${result.limitation}_` : '') + note;
  }

  if (/\b(credit|credits|balance|usage|spent)\b/.test(text)) {
    const [account, spent, transactions] = await Promise.all([
      prisma.creditAccount.findUnique({ where: { orgId: ctx.orgId } }),
      prisma.creditTransaction.aggregate({ where: { orgId: ctx.orgId, amount: { lt: 0 } }, _sum: { amount: true } }),
      prisma.creditTransaction.findMany({ where: { orgId: ctx.orgId }, orderBy: { createdAt: 'desc' }, take: 3 }),
    ]);
    return [
      `This workspace has **${account?.balance ?? 0} credits** left.`,
      '',
      `- Used lifetime: **${Math.abs(spent._sum.amount ?? 0)} credits**`,
      '',
      'Recent movements:',
      ...(transactions.length === 0
        ? ['- none yet']
        : transactions.map((t) => `- ${t.operation.toLowerCase().replace(/_/g, ' ')}: ${t.amount > 0 ? '+' : ''}${t.amount} (balance ${t.balanceAfter})`)),
    ].join('\n') + note;
  }

  const summary = await prisma.savedLead.count({ where: { orgId: ctx.orgId } });
  return [
    'I can work with your workspace data. No AI key is configured, so I am routing your request deterministically.',
    '',
    `- Saved leads: **${summary}**`,
    `- Your role: **${ctx.role}**`,
    '',
    'Try: "find 25 dental clinics in Pune with no website", "show my highest-scoring leads", "summarise campaign performance", or "write a pitch".',
  ].join('\n') + note;
}
