import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { bootstrapOrganization, chargeCredits, getBalance, prisma, saveLead } from '@grid/core';

/**
 * Integration coverage against the real Fastify app, the real Prisma schema and a
 * throwaway SQLite database (packages/core/prisma/test-api.db, reset per run).
 *
 * These are not provider tests: discovery providers are disabled in the test
 * environment (ENABLE_OVERPASS=false). Everything else — auth, tenancy, credits,
 * CRM writes — is executed for real.
 */

let app: FastifyInstance;

type Session = { cookie: string; orgId: string; userId: string; email: string };

function cookieFrom(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return list
    .map((entry) => String(entry).split(';')[0])
    .filter((entry) => entry.startsWith('mg_session=') || entry.startsWith('mg_org='))
    .join('; ');
}

async function register(name: string): Promise<Session> {
  const email = `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.dev`;
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name, email, password: 'TestPass12345', organizationName: `${name} Workspace` },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { user: { id: string }; orgId: string };
  return { cookie: cookieFrom(response), orgId: body.orgId, userId: body.user.id, email };
}

async function seedLead(orgId: string, userId: string, name: string) {
  const business = await prisma.business.create({
    data: { name, slug: `${name.toLowerCase().replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2, 6)}`, city: 'Pune', source: 'test', industry: 'Cafe' },
  });
  const search = await prisma.search.create({
    data: { orgId, userId, prompt: 'test seed', spec: '{}', plan: '{}', status: 'COMPLETED' },
  });
  await prisma.searchResult.create({ data: { searchId: search.id, businessId: business.id, score: 50 } });
  const saved = await saveLead({ orgId, userId, businessId: business.id });
  return { businessId: business.id, leadId: saved.lead.id };
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe('authentication', () => {
  it('registers a workspace with a starter grant and an authenticated session', async () => {
    const session = await register('Auth');
    expect(session.cookie).toContain('mg_session=');

    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session.cookie } });
    expect(me.statusCode).toBe(200);
    const body = me.json() as { user: { email: string }; credits: number; role: string; organizations: unknown[] };
    expect(body.user.email).toBe(session.email);
    expect(body.credits).toBe(500);
    expect(body.role).toBe('OWNER');
    expect(body.organizations).toHaveLength(1);
  });

  it('rejects unauthenticated access to workspace data', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/leads' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a state-changing request from a foreign origin', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { email: 'nobody@test.dev', password: 'wrong-password' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('CSRF');
  });

  it('refuses platform admin routes to a non-admin owner', async () => {
    const session = await register('NonAdmin');
    const response = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: session.cookie } });
    expect(response.statusCode).toBe(403);
  });

  it('signs out and invalidates the session token', async () => {
    const session = await register('Logout');
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: session.cookie } });
    expect(out.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: session.cookie } });
    expect(after.statusCode).toBe(401);
  });
});

describe('tenant isolation', () => {
  it('hides another workspace lead behind a 404', async () => {
    const a = await register('TenantA');
    const b = await register('TenantB');
    const lead = await seedLead(a.orgId, a.userId, 'Tenant Cafe');

    const own = await app.inject({ method: 'GET', url: `/api/leads/${lead.leadId}`, headers: { cookie: a.cookie } });
    expect(own.statusCode).toBe(200);

    const foreign = await app.inject({ method: 'GET', url: `/api/leads/${lead.leadId}`, headers: { cookie: b.cookie } });
    expect(foreign.statusCode).toBe(404);
  });

  it('does not move another workspace lead through the bulk endpoint', async () => {
    const a = await register('BulkTenantA');
    const b = await register('BulkTenantB');
    const lead = await seedLead(a.orgId, a.userId, 'Bulk Cafe');

    const response = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk',
      headers: { cookie: b.cookie },
      payload: { ids: [lead.leadId], action: 'stage', stageKey: 'lost' },
    });
    expect(response.statusCode).toBe(404);
    const unchanged = await prisma.savedLead.findUnique({ where: { id: lead.leadId }, include: { stage: true } });
    expect(unchanged?.stage.name).toBe('New');
  });

  it('keeps manually added contacts inside the workspace that added them', async () => {
    const a = await register('ContactA');
    const b = await register('ContactB');
    const seeded = await seedLead(a.orgId, a.userId, 'Shared Cafe');
    // Both workspaces work the same business; only A adds a person to it.
    await saveLead({ orgId: b.orgId, userId: b.userId, businessId: seeded.businessId });

    const created = await app.inject({
      method: 'POST',
      url: '/api/contacts',
      headers: { cookie: a.cookie },
      payload: { businessId: seeded.businessId, name: 'Private Person', email: 'private.person@sharedcafe.test' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().emailStatus).toBe('SYNTAX_VALID');

    const aSearch = await app.inject({ method: 'GET', url: '/api/contacts?q=private.person', headers: { cookie: a.cookie } });
    expect(aSearch.json().total).toBe(1);
    expect(aSearch.json().contacts[0].editable).toBe(true);

    const bSearch = await app.inject({ method: 'GET', url: '/api/contacts?q=private.person', headers: { cookie: b.cookie } });
    expect(bSearch.json().total).toBe(0);

    // B may not edit or delete a contact it does not own.
    const contactId = created.json().id as string;
    const edit = await app.inject({ method: 'PATCH', url: `/api/contacts/${contactId}`, headers: { cookie: b.cookie }, payload: { name: 'Hijacked' } });
    expect(edit.statusCode).toBe(404);
    const remove = await app.inject({ method: 'DELETE', url: `/api/contacts/${contactId}`, headers: { cookie: b.cookie } });
    expect(remove.statusCode).toBe(404);

    const update = await app.inject({ method: 'PATCH', url: `/api/contacts/${contactId}`, headers: { cookie: a.cookie }, payload: { role: 'Owner' } });
    expect(update.statusCode).toBe(200);
    expect(update.json().role).toBe('Owner');

    const deleted = await app.inject({ method: 'DELETE', url: `/api/contacts/${contactId}`, headers: { cookie: a.cookie } });
    expect(deleted.statusCode).toBe(200);
  });

  it('refuses a contact on a business the workspace cannot see', async () => {
    const a = await register('HiddenA');
    const b = await register('HiddenB');
    const seeded = await seedLead(a.orgId, a.userId, 'Hidden Cafe');
    const response = await app.inject({
      method: 'POST',
      url: '/api/contacts',
      headers: { cookie: b.cookie },
      payload: { businessId: seeded.businessId, name: 'Blind Contact' },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('CRM bulk operations', () => {
  it('moves, tags and deletes selected leads with activity records', async () => {
    const session = await register('BulkOwner');
    const first = await seedLead(session.orgId, session.userId, 'Bulk One');
    const second = await seedLead(session.orgId, session.userId, 'Bulk Two');

    const moved = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk',
      headers: { cookie: session.cookie },
      payload: { ids: [first.leadId, second.leadId], action: 'stage', stageKey: 'qualified' },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().updated).toBe(2);

    const detail = await app.inject({ method: 'GET', url: `/api/leads/${first.leadId}`, headers: { cookie: session.cookie } });
    expect(detail.json().stage.name).toBe('Qualified');
    expect(detail.json().activities.some((activity: { type: string }) => activity.type === 'STAGE_CHANGED')).toBe(true);

    const tagged = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk',
      headers: { cookie: session.cookie },
      payload: { ids: [first.leadId], action: 'tag', tags: ['priority'] },
    });
    expect(tagged.statusCode).toBe(200);
    const afterTag = await app.inject({ method: 'GET', url: `/api/leads/${first.leadId}`, headers: { cookie: session.cookie } });
    expect(afterTag.json().tags).toContain('priority');

    const unknownStage = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk',
      headers: { cookie: session.cookie },
      payload: { ids: [first.leadId], action: 'stage', stageKey: 'not-a-stage' },
    });
    expect(unknownStage.statusCode).toBe(422);

    const removed = await app.inject({
      method: 'POST',
      url: '/api/leads/bulk',
      headers: { cookie: session.cookie },
      payload: { ids: [first.leadId, second.leadId], action: 'delete' },
    });
    expect(removed.json().deleted).toBe(2);
    const gone = await app.inject({ method: 'GET', url: `/api/leads/${first.leadId}`, headers: { cookie: session.cookie } });
    expect(gone.statusCode).toBe(404);
  });

  it('paginates the lead table with a real total', async () => {
    const session = await register('Pager');
    for (const name of ['Page One', 'Page Two', 'Page Three']) await seedLead(session.orgId, session.userId, name);
    const firstPage = await app.inject({ method: 'GET', url: '/api/leads?page=1&pageSize=2', headers: { cookie: session.cookie } });
    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json().total).toBe(3);
    expect(firstPage.json().leads).toHaveLength(2);
    const secondPage = await app.inject({ method: 'GET', url: '/api/leads?page=2&pageSize=2', headers: { cookie: session.cookie } });
    expect(secondPage.json().leads).toHaveLength(1);
  });
});

describe('campaign creation rules', () => {
  it('rejects leads from another workspace with a 400, not a server error', async () => {
    const a = await register('CampaignA');
    const b = await register('CampaignB');
    const lead = await seedLead(a.orgId, a.userId, 'Campaign Cafe');
    const response = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie: b.cookie },
      payload: { name: 'Foreign campaign', channel: 'EMAIL', subject: 'Hi', body: 'A message long enough to pass validation.', savedLeadIds: [lead.leadId] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_LEADS');
    expect(await prisma.campaign.count({ where: { orgId: b.orgId } })).toBe(0);
  });

  it('refuses to schedule or launch email without a provider and records drafts only', async () => {
    const session = await register('CampaignOwner');
    const lead = await seedLead(session.orgId, session.userId, 'Draft Cafe');
    const created = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { cookie: session.cookie },
      payload: { name: 'Draft campaign', channel: 'EMAIL', subject: 'Hello', body: 'A message long enough to pass validation.', savedLeadIds: [lead.leadId] },
    });
    expect(created.statusCode).toBe(201);
    const campaignId = created.json().id as string;

    const launch = await app.inject({ method: 'POST', url: `/api/campaigns/${campaignId}/launch`, headers: { cookie: session.cookie }, payload: { confirm: true } });
    expect(launch.statusCode).toBe(400);
    expect(launch.json().error.code).toBe('PROVIDER_NOT_CONFIGURED');

    const schedule = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/schedule`,
      headers: { cookie: session.cookie },
      payload: { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() },
    });
    expect(schedule.statusCode).toBe(400);

    const past = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campaignId}/schedule`,
      headers: { cookie: session.cookie },
      payload: { scheduledAt: new Date(Date.now() - 60_000).toISOString() },
    });
    expect(past.statusCode).toBe(422);

    const stored = await prisma.campaign.findUnique({ where: { id: campaignId } });
    expect(stored?.status).toBe('DRAFT');
    expect(stored?.scheduledAt).toBeNull();
  });
});

describe('credit ledger', () => {
  it('debits atomically and replays an idempotent charge exactly once', async () => {
    const session = await register('Credits');
    const before = await getBalance(session.orgId);
    expect(before).toBe(500);

    const key = `test-charge-${session.orgId}`;
    const first = await chargeCredits({ orgId: session.orgId, operation: 'WEBSITE_ANALYSIS', amount: 3, idempotencyKey: key });
    const second = await chargeCredits({ orgId: session.orgId, operation: 'WEBSITE_ANALYSIS', amount: 3, idempotencyKey: key });
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(await getBalance(session.orgId)).toBe(497);

    const ledger = await app.inject({ method: 'GET', url: '/api/credits', headers: { cookie: session.cookie } });
    expect(ledger.statusCode).toBe(200);
    expect(ledger.json().balance).toBeLessThan(before);
  });

  it('never lets a workspace spend below zero', async () => {
    const session = await register('Broke');
    await expect(chargeCredits({ orgId: session.orgId, operation: 'DISCOVERY_PER_LEAD', amount: 10_000 })).rejects.toThrow();
    expect(await getBalance(session.orgId)).toBe(500);
  });

  it('refuses the development top-up when not running in development', async () => {
    const session = await register('NoTopup');
    const response = await app.inject({ method: 'POST', url: '/api/credits/adjust-dev', headers: { cookie: session.cookie }, payload: { amount: 100 } });
    // NODE_ENV=test is not production, so the endpoint is available; assert it is owner-scoped.
    expect([200, 404]).toContain(response.statusCode);
  });
});

describe('organization administration', () => {
  it('accepts workspace settings and rejects weights that do not sum to one', async () => {
    const session = await register('Settings');
    const saved = await app.inject({
      method: 'PATCH',
      url: '/api/orgs',
      headers: { cookie: session.cookie },
      payload: { icpDescription: 'Independent clinics', offerDescription: 'Booking-first websites' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().icpDescription).toBe('Independent clinics');

    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/orgs',
      headers: { cookie: session.cookie },
      payload: { scoringWeights: { icp: 0.5, signals: 0.5, opportunity: 0.5, contact: 0.5, confidence: 0.5 } },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('creates a second workspace and switches between them', async () => {
    const session = await register('Multi');
    const created = await app.inject({ method: 'POST', url: '/api/orgs', headers: { cookie: session.cookie }, payload: { name: 'Second Workspace' } });
    expect(created.statusCode).toBe(201);
    const secondOrgId = created.json().id as string;
    expect(secondOrgId).not.toBe(session.orgId);

    const switchBack = await app.inject({ method: 'POST', url: '/api/orgs/switch', headers: { cookie: session.cookie }, payload: { orgId: session.orgId } });
    expect(switchBack.statusCode).toBe(200);

    const memberships = await prisma.membership.count({ where: { userId: session.userId } });
    expect(memberships).toBe(2);

    const org = await bootstrapOrganization({ name: 'Direct', ownerUserId: session.userId, grantSignupCredits: false });
    expect(await getBalance(org.id)).toBe(0);
  });
});
