#!/usr/bin/env node
/**
 * Live security probe against a running API.
 *
 * Usage: node scripts/verify-security.mjs [email] [password] [apiUrl]
 * Defaults target the local development stack.
 *
 * It signs in as an existing account, registers one throwaway second workspace
 * to test tenant isolation, and asserts the authorization, CSRF, payment and
 * header behaviour with real HTTP requests. It never deletes project data; the
 * throwaway workspace it creates stays behind like any other signup.
 */
const email = process.argv[2] ?? 'asha@gridtest.dev';
const password = process.argv[3] ?? 'GridTest12345';
const base = process.argv[4] ?? process.env.API_URL ?? 'http://127.0.0.1:8787';
const web = process.env.WEB_URL ?? 'http://127.0.0.1:5173';
const ORIGIN = process.env.WEB_ORIGIN ?? 'http://127.0.0.1:5173';

const results = [];
const check = (label, pass, detail) => {
  results.push(Boolean(pass));
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

function client(origin = ORIGIN) {
  let cookie = '';
  return async (path, options = {}) => {
    const res = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        ...(cookie ? { cookie } : {}),
        ...(options.headers ?? {}),
      },
    });
    const raw = res.headers.getSetCookie?.() ?? [];
    if (raw.length) cookie = raw.map((entry) => entry.split(';')[0]).join('; ');
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text.slice(0, 160);
    }
    return { status: res.status, body, headers: res.headers, setCookie: raw };
  };
}

// --- anonymous walls ------------------------------------------------------
const anon = client();
check('anonymous GET /api/leads is 401', (await anon('/api/leads')).status === 401);
check('anonymous GET /api/admin/overview is 401', (await anon('/api/admin/overview')).status === 401);
check(
  'anonymous POST /api/leads/bulk is 401',
  (await anon('/api/leads/bulk', { method: 'POST', body: JSON.stringify({ ids: ['x'], action: 'delete' }) })).status === 401,
);
check('anonymous GET /api/credits is 401', (await anon('/api/credits')).status === 401);

// --- CSRF -----------------------------------------------------------------
const evil = client('https://evil.example');
const csrf = await evil('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
check('cross-origin state-changing request is refused', csrf.status === 403, `status ${csrf.status}`);

// --- owner session --------------------------------------------------------
const owner = client();
const login = await owner('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
check('owner login', login.status === 200, `status ${login.status}`);
const cookieFlags = (login.setCookie ?? []).join(' | ');
check('session cookie is HttpOnly', /HttpOnly/i.test(cookieFlags), cookieFlags.slice(0, 70));
check('session cookie is SameSite', /SameSite/i.test(cookieFlags));

const leads = await owner('/api/leads?page=1&pageSize=1');
const victimLead = leads.body?.leads?.[0];
check('owner lead list loads', leads.status === 200 && Boolean(victimLead), `total ${leads.body?.total}`);
const creditsBefore = (await owner('/api/credits')).body?.balance;

// --- a second, unrelated tenant ------------------------------------------
const stamp = Date.now();
const second = client();
const reg = await second('/api/auth/register', {
  method: 'POST',
  body: JSON.stringify({
    email: `sec-${stamp}@gridtest.dev`,
    password: 'SecProbe12345',
    name: 'Security Probe',
    organizationName: `Security Probe ${stamp}`,
  }),
});
check('second account registered', reg.status === 201, `status ${reg.status}`);

check('workspace owner is not a platform admin (overview)', (await second('/api/admin/overview')).status === 403);
check('workspace owner is not a platform admin (users)', (await second('/api/admin/users')).status === 403);

if (victimLead) {
  check('cross-tenant lead read is 404', (await second(`/api/leads/${victimLead.id}`)).status === 404);
  const bulk = await second('/api/leads/bulk', {
    method: 'POST',
    body: JSON.stringify({ ids: [victimLead.id], action: 'delete' }),
  });
  check('cross-tenant bulk delete is refused', bulk.status === 404 || bulk.status === 403, `status ${bulk.status}`);
  const campaign = await second('/api/campaigns', {
    method: 'POST',
    body: JSON.stringify({
      name: 'cross tenant probe',
      channel: 'EMAIL',
      subject: 'probe',
      body: 'Hello from a security probe campaign',
      savedLeadIds: [victimLead.id],
    }),
  });
  check('cross-tenant campaign lead is refused', [400, 403, 404].includes(campaign.status), `status ${campaign.status} ${campaign.body?.error?.code ?? ''}`);
}
const attackerLeads = await second('/api/leads?page=1&pageSize=50');
check('new tenant sees none of the other tenant leads', attackerLeads.status === 200 && attackerLeads.body.total === 0, `total ${attackerLeads.body?.total}`);

// --- payment forgery ------------------------------------------------------
const forgedVerify = await owner('/api/billing/verify', {
  method: 'POST',
  body: JSON.stringify({ razorpay_order_id: 'order_fake', razorpay_payment_id: 'pay_fake', razorpay_signature: 'deadbeef' }),
});
check('forged payment signature is rejected', [400, 422].includes(forgedVerify.status), `status ${forgedVerify.status}`);
const creditsAfter = (await owner('/api/credits')).body?.balance;
check('forged payment granted no credits', creditsBefore === creditsAfter, `${creditsBefore} → ${creditsAfter}`);

const razorpayHook = await fetch(`${base}/api/webhooks/razorpay`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_forged', amount: 99999900, order_id: 'order_x' } } },
  }),
});
check('unsigned Razorpay webhook is rejected', razorpayHook.status >= 400, `status ${razorpayHook.status}`);

const resendHook = await fetch(`${base}/api/webhooks/resend`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'svix-id': 'msg_forged',
    'svix-timestamp': String(Math.floor(Date.now() / 1000)),
    'svix-signature': 'v1,AAAA',
  },
  body: JSON.stringify({ type: 'email.delivered', data: { email_id: 'x' } }),
});
check('forged Resend webhook is rejected', resendHook.status >= 400, `status ${resendHook.status}`);

// --- headers and asset exposure ------------------------------------------
const health = await fetch(`${base}/api/health`);
check('x-content-type-options is nosniff', health.headers.get('x-content-type-options') === 'nosniff', String(health.headers.get('x-content-type-options')));
check('x-frame-options is DENY', health.headers.get('x-frame-options') === 'DENY', String(health.headers.get('x-frame-options')));
const dotenv = await fetch(`${web}/.env`);
const dotenvText = await dotenv.text();
check('.env is not served by the web host', !dotenvText.includes('SESSION_SECRET'), `status ${dotenv.status}`);

const failed = results.filter((result) => !result).length;
console.log(`\n${results.length - failed}/${results.length} security checks passed`);
process.exit(failed ? 1 : 0);
