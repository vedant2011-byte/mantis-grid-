#!/usr/bin/env node
/**
 * Live smoke test for the endpoints added in this pass, against a running API.
 * Usage: node scripts/verify-api.mjs [email] [password]
 * It uses the real session cookie flow and prints every status code.
 */
const base = process.env.API_URL ?? 'http://127.0.0.1:8787';
const email = process.argv[2] ?? 'asha@gridtest.dev';
const password = process.argv[3] ?? 'GridTest12345';

let cookie = '';
async function call(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(options.headers ?? {}),
    },
  });
  const raw = response.headers.getSetCookie?.() ?? [];
  if (raw.length) cookie = raw.map((entry) => entry.split(';')[0]).join('; ');
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 200);
  }
  return { status: response.status, body };
}

const results = [];
function check(label, condition, detail) {
  results.push({ label, pass: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

const login = await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
check('login', login.status === 200, `status ${login.status}`);

const leads = await call('/api/leads?page=1&pageSize=2');
check('leads pagination returns total', leads.status === 200 && typeof leads.body.total === 'number', `total ${leads.body?.total}, rows ${leads.body?.leads?.length}`);
const lead = leads.body?.leads?.[0];
if (!lead) {
  console.log('No saved lead available; contact checks skipped.');
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}

const secondPage = await call('/api/leads?page=2&pageSize=1');
check('second page responds', secondPage.status === 200, `rows ${secondPage.body?.leads?.length}`);

const created = await call('/api/contacts', {
  method: 'POST',
  body: JSON.stringify({ businessId: lead.businessId, name: 'QA Contact', role: 'Manager', email: 'qa.contact@example.com' }),
});
check('contact created', created.status === 201, `status ${created.status} ${created.body?.emailStatus ?? ''}`);

const search = await call('/api/contacts?q=qa.contact@example.com');
check('contact search finds it and marks it editable', search.status === 200 && search.body.total === 1 && search.body.contacts[0].editable === true, `total ${search.body?.total}`);

const patched = await call(`/api/contacts/${created.body?.id}`, { method: 'PATCH', body: JSON.stringify({ role: 'Director' }) });
check('contact updated', patched.status === 200 && patched.body.role === 'Director', `role ${patched.body?.role}`);

const invalid = await call('/api/contacts', { method: 'POST', body: JSON.stringify({ businessId: 'not-a-business', name: 'Nope' }) });
check('contact on unknown business is refused', invalid.status === 404, `status ${invalid.status}`);

const deleted = await call(`/api/contacts/${created.body?.id}`, { method: 'DELETE' });
check('contact deleted', deleted.status === 200, `status ${deleted.status}`);

const tagged = await call('/api/leads/bulk', { method: 'POST', body: JSON.stringify({ ids: [lead.id], action: 'tag', tags: ['qa-bulk'] }) });
check('bulk tag applied', tagged.status === 200 && tagged.body.updated === 1, `updated ${tagged.body?.updated}`);

const detail = await call(`/api/leads/${lead.id}`);
check('tag persisted on the lead', Array.isArray(detail.body?.tags) && detail.body.tags.includes('qa-bulk'), (detail.body?.tags ?? []).join(','));

const badStage = await call('/api/leads/bulk', { method: 'POST', body: JSON.stringify({ ids: [lead.id], action: 'stage', stageKey: 'nope' }) });
check('unknown bulk stage rejected', badStage.status === 422, `status ${badStage.status}`);

const foreignBulk = await call('/api/leads/bulk', { method: 'POST', body: JSON.stringify({ ids: ['not-a-lead'], action: 'delete' }) });
check('bulk delete of a foreign id is refused', foreignBulk.status === 404, `status ${foreignBulk.status}`);

const campaigns = await call('/api/campaigns');
const campaignId = campaigns.body?.campaigns?.[0]?.id;
if (campaignId) {
  const scheduled = await call(`/api/campaigns/${campaignId}/schedule`, {
    method: 'POST',
    body: JSON.stringify({ scheduledAt: new Date(Date.now() + 3600_000).toISOString() }),
  });
  check('scheduling without an email provider is refused with a reason', scheduled.status === 400 && scheduled.body?.error?.code === 'PROVIDER_NOT_CONFIGURED', `status ${scheduled.status} ${scheduled.body?.error?.code ?? ''}`);
}

const health = await call('/api/health');
check('health endpoint ok', health.status === 200 && health.body.status === 'ok');

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
