#!/usr/bin/env node
/**
 * End-to-end data-flow verification against a running API.
 *
 * Covers the flows the smoke test does not: CSV/XLSX import and export,
 * campaign creation + template preview + provider gating, team invitations,
 * email verification, password reset, pipeline stage moves and the credit
 * ledger. Every check runs against the real HTTP API and the real database.
 *
 * Usage: node scripts/verify-flows.mjs [apiBaseUrl]
 * Requires DEV_EXPOSE_TOKENS=true (development/staging only) to read the
 * verification, invitation and reset tokens from the API responses.
 */
const base = process.argv[2] ?? process.env.API_URL ?? 'http://127.0.0.1:8787';
const stamp = Date.now().toString(36);
const owner = { email: `flows-owner-${stamp}@gridtest.dev`, password: 'GridTest12345' };
const invitee = { email: `flows-invitee-${stamp}@gridtest.dev`, password: 'GridTest12345' };

const results = [];
function check(label, condition, detail) {
  results.push({ label, pass: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

class Session {
  constructor() {
    this.cookie = '';
  }

  async call(path, options = {}) {
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(options.headers ?? {}),
      },
    });
    const setCookies = response.headers.getSetCookie?.() ?? [];
    if (setCookies.length) this.cookie = setCookies.map((entry) => entry.split(';')[0]).join('; ');
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      return { status: response.status, body: await response.json(), headers: response.headers };
    }
    return { status: response.status, buffer: Buffer.from(await response.arrayBuffer()), headers: response.headers };
  }
}

const ownerSession = new Session();

// ---------------------------------------------------------------- registration
const registered = await ownerSession.call('/api/auth/register', {
  method: 'POST',
  body: JSON.stringify({ name: 'Flow Owner', email: owner.email, password: owner.password, organizationName: `Flow Workspace ${stamp}` }),
});
check('register on this server', registered.status === 201, `status ${registered.status} delivery ${registered.body?.emailDelivery ?? ''}`);

const verifyToken = registered.body?.verification?.token ?? null;
check('verification token exposed for staging', Boolean(verifyToken));

// ------------------------------------------------------------- CSV import/export
const csv = [
  'Business Name,City,State,Country,Website,Phone,Email,Industry',
  `Blue Bottle ${stamp},Pune,Maharashtra,India,https://bluebottle.example,+919800000001,owner@bluebottle.example,Cafe`,
  `Cafe Mocha ${stamp},Pune,Maharashtra,India,,+919800000002,,Cafe`,
  `+SUM(1,1),Pune,Maharashtra,India,,, ,Injection`,
  ',Pune,Maharashtra,India,,, ,Missing name',
].join('\n');

const imported = await ownerSession.call('/api/import', {
  method: 'POST',
  body: JSON.stringify({ filename: 'leads.csv', base64: Buffer.from(csv, 'utf8').toString('base64') }),
});
check('CSV import accepted and rows created', imported.status === 201 && imported.body?.imported === 3, `status ${imported.status} imported ${imported.body?.imported} skipped ${imported.body?.skipped}`);
check('CSV import reports the row it skipped', Array.isArray(imported.body?.errors) && imported.body.errors.some((line) => /missing business name/i.test(line)), imported.body?.errors?.[0]);

const jobs = await ownerSession.call('/api/import/jobs');
check('import job recorded as completed', jobs.status === 200 && jobs.body?.jobs?.[0]?.status === 'COMPLETED', `status ${jobs.body?.jobs?.[0]?.status}`);

const invalidImport = await ownerSession.call('/api/import', {
  method: 'POST',
  body: JSON.stringify({ filename: 'leads.txt', base64: Buffer.from('a,b\n1,2', 'utf8').toString('base64') }),
});
check('unsupported import extension is refused as a client error', invalidImport.status >= 400 && invalidImport.status < 500, `status ${invalidImport.status}`);

const leads = await ownerSession.call('/api/leads?page=1&pageSize=50');
check('imported leads appear in the lead table', leads.status === 200 && leads.body?.total >= 3, `total ${leads.body?.total}`);
const lead = leads.body?.leads?.find((row) => row.name?.includes(stamp));
const injectionLead = leads.body?.leads?.find((row) => row.name?.startsWith('+SUM'));

const csvExport = await ownerSession.call(`/api/export?format=csv&ids=${lead?.id}`);
check('CSV export returns a CSV attachment', csvExport.status === 200 && csvExport.headers.get('content-type')?.includes('text/csv'), `status ${csvExport.status}`);
const csvText = csvExport.buffer?.toString('utf8') ?? '';
check('CSV export contains the header row and the lead', csvText.includes('Business name') && csvText.includes(stamp));
check('CSV export does not start with a byte-order mark', !csvText.startsWith('\uFEFF'));

if (injectionLead) {
  const guarded = await ownerSession.call(`/api/export?format=csv&ids=${injectionLead.id}`);
  const guardedText = guarded.buffer?.toString('utf8') ?? '';
  check('export neutralises spreadsheet formula injection', guardedText.includes(`'+SUM`), guardedText.split('\n')[1]?.slice(0, 40));
}

const xlsx = await ownerSession.call(`/api/export?format=xlsx&ids=${lead?.id}`);
check('XLSX export returns a real spreadsheet', xlsx.status === 200 && xlsx.buffer?.[0] === 0x50 && xlsx.buffer?.[1] === 0x4b, `status ${xlsx.status} bytes ${xlsx.buffer?.length}`);

const foreignExport = await ownerSession.call('/api/export?format=csv&ids=not-a-lead');
check('export of an unknown lead id is refused', foreignExport.status === 403, `status ${foreignExport.status}`);

// ------------------------------------------------------------------- pipeline
const pipeline = await ownerSession.call('/api/pipeline');
const stages = pipeline.body?.stages ?? [];
check('pipeline returns the default stages', pipeline.status === 200 && stages.length >= 3, `stages ${stages.map((stage) => stage.key).join(',')}`);

const targetStage = stages[stages.length - 1];
const moved = await ownerSession.call(`/api/leads/${lead?.id}`, { method: 'PATCH', body: JSON.stringify({ stageKey: targetStage?.key }) });
check('lead stage change through the pipeline endpoint', moved.status === 200, `status ${moved.status}`);

const afterMove = await ownerSession.call('/api/pipeline');
check('moved lead now sits in the target stage', afterMove.body?.stages?.find((stage) => stage.key === targetStage?.key)?.leads?.some((row) => row.id === lead?.id), targetStage?.key);

// ------------------------------------------------------------------ campaigns
const campaign = await ownerSession.call('/api/campaigns', {
  method: 'POST',
  body: JSON.stringify({
    name: `Outreach ${stamp}`,
    channel: 'EMAIL',
    subject: 'A quick idea for {{business_name}}',
    body: 'Hi {{contact_name}}, I noticed {{business_name}} in {{city}}. Worth a short call?',
    savedLeadIds: [lead?.id],
  }),
});
check('campaign draft created from saved leads', campaign.status === 201 && campaign.body?.stats?.total >= 1, `status ${campaign.status} recipients ${campaign.body?.stats?.total}`);

const preview = await ownerSession.call('/api/campaigns/preview', {
  method: 'POST',
  body: JSON.stringify({ subject: 'Idea for {{business_name}}', body: 'Hi {{contact_name}}, about {{business_name}} in {{city}}.', savedLeadId: lead?.id }),
});
check('template preview resolves variables from the lead', preview.status === 200 && preview.body?.body?.includes(stamp) && !preview.body.body.includes('{{'), preview.body?.body?.slice(0, 60));

const scheduleWithoutProvider = await ownerSession.call(`/api/campaigns/${campaign.body?.id}/schedule`, {
  method: 'POST',
  body: JSON.stringify({ scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
});
check('scheduling without an email provider is refused with a reason', scheduleWithoutProvider.status === 400 && scheduleWithoutProvider.body?.error?.code === 'PROVIDER_NOT_CONFIGURED', scheduleWithoutProvider.body?.error?.code);

const launchWithoutConfirm = await ownerSession.call(`/api/campaigns/${campaign.body?.id}/launch`, { method: 'POST', body: JSON.stringify({}) });
check('launch requires explicit confirmation', launchWithoutConfirm.status === 400 && launchWithoutConfirm.body?.error?.code === 'CONFIRMATION_REQUIRED', launchWithoutConfirm.body?.error?.code);

const launchWithoutProvider = await ownerSession.call(`/api/campaigns/${campaign.body?.id}/launch`, { method: 'POST', body: JSON.stringify({ confirm: true }) });
check('launch without an email provider is refused', launchWithoutProvider.status === 400 && launchWithoutProvider.body?.error?.code === 'PROVIDER_NOT_CONFIGURED', launchWithoutProvider.body?.error?.code);

const testSend = await ownerSession.call(`/api/campaigns/${campaign.body?.id}/test`, { method: 'POST', body: JSON.stringify({ to: owner.email }) });
check('test send reports NOT_CONFIGURED instead of pretending to deliver', testSend.status === 200 && testSend.body?.status === 'NOT_CONFIGURED', `${testSend.body?.status} ${testSend.body?.provider ?? ''}`);

// --------------------------------------------------------------------- credits
const before = await ownerSession.call('/api/auth/me');
const topUp = await ownerSession.call('/api/credits/adjust-dev', { method: 'POST', body: JSON.stringify({ amount: 25 }) });
check('development credit top-up writes to the ledger', topUp.status === 200 && topUp.body?.balance === (before.body?.credits ?? 0) + 25, `${before.body?.credits} → ${topUp.body?.balance}`);

// ------------------------------------------------------- email verification
const verified = await ownerSession.call('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: verifyToken }) });
check('email verification accepts a fresh token', verified.status === 200 && verified.body?.verified === true, `status ${verified.status}`);

const replay = await ownerSession.call('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: verifyToken }) });
check('verification token cannot be replayed', replay.status === 400, `status ${replay.status}`);

const meVerified = await ownerSession.call('/api/auth/me');
check('account is marked verified', meVerified.body?.needsEmailVerification === false);

// ------------------------------------------------------------------ invitations
const invite = await ownerSession.call('/api/orgs/invites', { method: 'POST', body: JSON.stringify({ email: invitee.email, role: 'MEMBER' }) });
const inviteUrl = invite.body?.inviteUrl ?? '';
const inviteToken = inviteUrl ? new URL(inviteUrl).searchParams.get('invite') : null;
check('invitation created with a usable token', invite.status === 201 && Boolean(inviteToken), `delivery ${invite.body?.delivery}`);

const inviteLookup = await ownerSession.call(`/api/auth/invite/${inviteToken}`);
check('invitation lookup returns the invited address', inviteLookup.status === 200 && inviteLookup.body?.email === invitee.email, `status ${inviteLookup.status}`);

const inviteeSession = new Session();
const inviteeRegister = await inviteeSession.call('/api/auth/register', {
  method: 'POST',
  body: JSON.stringify({ name: 'Flow Invitee', email: invitee.email, password: invitee.password, organizationName: 'Ignored Workspace', inviteToken }),
});
check('invited account joins the inviting workspace', inviteeRegister.status === 201 && inviteeRegister.body?.orgId === registered.body?.orgId, `status ${inviteeRegister.status}`);

const members = await ownerSession.call('/api/orgs/members');
check('workspace now lists two members', members.status === 200 && members.body?.members?.length === 2, `members ${members.body?.members?.length}`);
check('pending invitation is no longer listed', (members.body?.invitations ?? []).length === 0);

const inviteeMembership = members.body?.members?.find((member) => member.email === invitee.email);
const roleChange = await ownerSession.call(`/api/orgs/members/${inviteeMembership?.id}`, { method: 'PATCH', body: JSON.stringify({ role: 'VIEWER' }) });
check('owner can change a member role', roleChange.status === 200 && roleChange.body?.role === 'VIEWER', `role ${roleChange.body?.role}`);

const viewerWrite = await inviteeSession.call('/api/campaigns', {
  method: 'POST',
  body: JSON.stringify({ name: 'Viewer attempt', channel: 'EMAIL', subject: 'x', body: 'This should be refused by the role check.', savedLeadIds: [lead?.id] }),
});
check('a viewer cannot create campaigns', viewerWrite.status === 403, `status ${viewerWrite.status}`);

const removed = await ownerSession.call(`/api/orgs/members/${inviteeMembership?.id}`, { method: 'DELETE' });
check('owner can remove a member', removed.status === 200 || removed.status === 204, `status ${removed.status}`);

// --------------------------------------------------------------- password reset
const forgot = await ownerSession.call('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: owner.email }) });
check('password reset request issues a token', forgot.status === 200 && Boolean(forgot.body?.devToken), `status ${forgot.status}`);

const unknownForgot = await ownerSession.call('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: `nobody-${stamp}@gridtest.dev` }) });
check('unknown address gets the same uniform response', unknownForgot.status === 200 && unknownForgot.body?.sent === true && !unknownForgot.body?.devToken);

const newPassword = 'GridTest67890';
const reset = await ownerSession.call('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ token: forgot.body?.devToken, password: newPassword }) });
check('password reset accepted', reset.status === 200 && reset.body?.reset === true, `status ${reset.status}`);

const oldLogin = await new Session().call('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: owner.email, password: owner.password }) });
check('old password no longer works', oldLogin.status === 401, `status ${oldLogin.status}`);

const newLogin = await new Session().call('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: owner.email, password: newPassword }) });
check('new password works', newLogin.status === 200, `status ${newLogin.status}`);

const staleSession = await ownerSession.call('/api/auth/me');
check('reset invalidated existing sessions', staleSession.status === 401, `status ${staleSession.status}`);

// ----------------------------------------------------------------------- CSRF
const csrf = await ownerSession.call('/api/auth/login', {
  method: 'POST',
  headers: { origin: 'https://evil.example' },
  body: JSON.stringify({ email: owner.email, password: newPassword }),
});
check('foreign-origin mutation is rejected', csrf.status === 403 && csrf.body?.error?.code === 'CSRF', csrf.body?.error?.code);

const failed = results.filter((row) => !row.pass);
console.log(`\n${results.length - failed.length}/${results.length} flow checks passed`);
if (failed.length) {
  console.log('Failed:');
  for (const row of failed) console.log(`  - ${row.label}${row.detail ? ` (${row.detail})` : ''}`);
}
process.exit(failed.length === 0 ? 0 : 1);
