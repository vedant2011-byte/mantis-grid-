# Deployment

## Topology

The ₹0 target is one always-on VM that runs everything (see
[Free (₹0) target](#free-0-target-one-oracle-cloud-always-free-vm)); the table
below is the general split for other hosts.

| Piece | Runs on |
| --- | --- |
| `apps/web` | Static hosting (Vercel, Netlify, S3 + CDN) after `npm run build`, or the same Caddy that proxies `/api` |
| `apps/api` | Node 20+ host (Render, Fly, Railway, ECS, a VM) |
| `apps/worker` | Same image as the API, different start command |
| Database | Managed PostgreSQL (Neon, Supabase, RDS) |
| Files | Local disk by default; point the outbox at object storage for multi-instance deployments |

Set `API_URL` to the public API origin, `APP_URL`/`WEB_ORIGIN` to the web origin, and serve the SPA with a fallback to `index.html`. The Vite dev proxy only exists in development, so in production the SPA must call the API origin directly (configure a reverse proxy such as `/api/* → API`) or the API must be mounted on the same host.

## Environment

Required in production:

```
NODE_ENV=production
DATABASE_URL=postgresql://user:pass@host:5432/mantis
SESSION_SECRET=<32+ random bytes>
APP_URL=https://app.example.com
WEB_ORIGIN=https://app.example.com
API_URL=https://api.example.com
COOKIE_SECURE=true
DEV_EXPOSE_TOKENS=false
BILLING_DEV_MODE=false
```

Optional integrations: `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.

The API refuses to start with `DEV_EXPOSE_TOKENS=true` in production and refuses simulated payments when `NODE_ENV=production`.

### Settings verified against the source

Each variable below was traced to the code that reads it, not copied from memory.

| Variable | Read by | Effect if wrong |
| --- | --- | --- |
| `DATABASE_URL` | `packages/core/src/env.ts` → Prisma | Falls back to `file:./dev.db`, which does not exist on the host |
| `NODE_ENV` | `env.ts`, `server.ts`, error handler | Without `production`: insecure cookies, verbose error messages, dev payment path |
| `SESSION_SECRET` | `env.ts:42` | Production throws unless set and free of `dev-only` |
| `DEV_EXPOSE_TOKENS` | `env.ts:45` | Production throws if `true`; verification/reset links would leak into responses |
| `COOKIE_SECURE` | `env.ts` → `http.ts:98`, `auth.ts` | Defaults to `true` in production; `false` breaks secure-cookie transport |
| `BILLING_DEV_MODE` | `env.ts` | Defaults to `false` in production; `true` would enable simulated payments |
| `APP_URL`, `WEB_ORIGIN`, `API_URL` | `http.ts:assertSameOrigin`, CORS registration | Every state-changing request from the web origin is rejected with 403 |
| `PORT` | `env.ts:port` | Render injects it; the default is 8787 |
| `LOG_LEVEL` | Fastify logger | Pino level only, no security effect |
| `WORKER_CONCURRENCY`, `WORKER_POLL_MS` | `apps/worker/src/index.ts` | Worker throughput and idle poll interval |
| Provider keys | `env.ts` → `providerHealth()` | Absent keys report `NOT_CONFIGURED`, never a fake success |

Two runtime facts that the platform must satisfy:

- The API binds `HOST=0.0.0.0` when `NODE_ENV=production` (`apps/api/src/server.ts`), which is what a container platform needs.
- The session cookie is `httpOnly`, `SameSite=Lax`, host-only and `Secure` in production (`apps/api/src/http.ts`). Through the Vercel rewrite the browser sees it on the web origin, so it stays first-party; a cross-site API origin would have the cookie dropped.

`render.yaml` generates `SESSION_SECRET` separately for the API and the worker.
Only the API issues sessions, so the worker's copy is unused; keep the API value
stable across deploys or every session is invalidated.

## Switching SQLite → PostgreSQL

The schema is written for portability: no database enums, no arrays, JSON stored in `String` columns and parsed in `packages/core/src/db.ts`. Prisma allows one literal `provider` per schema file, so the PostgreSQL schema is **generated**, never hand-edited:

```bash
export DATABASE_URL='postgresql://user:pass@host:5432/mantis?schema=public&sslmode=require'
npm run db:prepare:postgres   # schema.postgres.prisma (provider = postgresql)
npm run db:validate:pg        # offline schema validation
npm run db:generate:pg        # generate the client from that schema
npm run db:deploy:pg          # prisma migrate deploy (applies migrations/)
npm run db:seed               # plans + feature flags
```

The initial migration is `packages/core/prisma/migrations/20261128000000_init_postgres/migration.sql`. It was generated with `prisma migrate diff --from-empty` and **has been executed** against PostgreSQL 16.4: it created 43 tables and 102 indexes, and the seed wrote the four plans. Replay it on every new environment with `npm run db:deploy:pg`, and check state with `npm run db:status:pg`.

The API and the worker are long-running Node processes. A static host or a
serverless platform without background processes cannot run them: discovery,
campaign delivery and scheduled launches only happen in the worker.

After `db:generate:pg`, the generated client targets PostgreSQL. Running the app against SQLite again requires `npm run db:generate` (the default schema). Local development keeps using `db push`.

No application code changes are required. One behavioural note: `contains` filters are case-sensitive on PostgreSQL and case-insensitive for ASCII on SQLite. Add `mode: 'insensitive'` to those filters if you need SQLite-like matching. See `docs/DATABASE.md` for the full guide — schema map, index rationale, backups, restore and a ledger-integrity query.

## Queue and worker

- Run at least one worker; discovery and campaigns are only processed there.
- Scale workers horizontally — claims are atomic.
- A single worker with concurrency 2 is enough for moderate volume; the send loop respects the configured per-minute rate limit.

## Health checks

`GET /api/health` returns database status and each provider's state. Point the platform probe at it. A `down` database returns a 503.

## First admin

New accounts are not administrators. Promote the first operator once:

```bash
npx tsx scripts/promote-admin.ts owner@example.com
```

Run it inside the deployed environment (or against the production database) so the flag is written where the API reads it.

## Backups

- PostgreSQL: platform snapshots plus a daily `pg_dump`.
- Uploads/outbox: back up the `uploads/` directory or move it to object storage.
- Credit ledger: never rewrite rows; corrections are new `ADJUSTMENT` entries.
- Restore procedure and the ledger reconciliation query: `docs/DATABASE.md`.

## Pre-flight verification

Before announcing a deployment, run these against the deployed stack:

```bash
curl -s https://api.example.com/api/health          # status ok, database up
API_URL=https://api.example.com node scripts/verify-api.mjs you@example.com '***'   # 14 live checks
```

Then walk one real workflow in the browser (register → discovery → save a lead → add a contact → campaign draft). Provider-dependent steps need their keys; see `docs/INTEGRATIONS.md`.

## Free (₹0) target: one Oracle Cloud Always Free VM

**This is the recommended target when the budget is zero.** The API and the worker
are long-running Node processes and the worker polls the database on a timer, so
any platform that sleeps, scales to zero, or runs only HTTP handlers breaks
campaign scheduling and discovery. One always-on ARM VM is the only free option
that runs the existing architecture unchanged: Caddy serves the built SPA and
reverse-proxies `/api` to Fastify on the same origin, PostgreSQL 16 runs locally,
and the worker runs as a second systemd service.

No code changes are required: the client already calls the relative path `/api`
with `credentials: 'include'`, and Fastify already sets `trustProxy: true`, so a
single origin with TLS means the session cookie is first-party and the CSRF origin
check passes.

### Free-tier comparison (limits read 28 November 2026)

| Platform | What is actually free | Why it is rejected or accepted |
| --- | --- | --- |
| **Oracle Cloud Always Free** | Ampere A1: **2 OCPU + 12 GB RAM** (reduced from 4/24 on 15 June 2026), 200 GB block storage, 10 TB egress/month, 2 × AMD micro VMs, no expiry | **Accepted.** No sleep, no scale-to-zero, no execution cap, commercial use allowed. Caveats below |
| Render Free | Web services only, 750 instance-hours, 512 MB, spins down after 15 min idle | **Rejected.** Background workers and cron jobs have no free instance type, and free Postgres is deleted 44 days after creation |
| Koyeb Free | 1 web service, 512 MB / 0.1 vCPU, scales to zero after 1 h idle | **Rejected.** "No workers or volumes on free"; the worker cannot run, and a $29 pre-authorisation hold is required |
| Railway Free | $1 of usage/month, services sleep after 5–10 min of *outbound* inactivity | **Rejected on budget.** $1 at roughly $10/GB-month RAM is about one 100 MB process-month — not an API plus a worker plus a database |
| Fly.io Free plan | $5 of usage/month, up to 3 Machines, card required | **Rejected.** The cheapest always-on machine is ~$2.19/month and Managed Postgres Developer is ~$4, so a working stack exceeds $5 and bills the difference |
| Neon Free (Postgres) | 1 GB storage, **100 CU-hours/project/month** (0.25 CU minimum = 400 hours of being awake), 5 GB egress, never expires | **Rejected as the store for an always-on worker.** The worker's `WORKER_POLL_MS=1500` loop keeps compute awake, so 744 h/month needs ~186 CU-hours and the database is suspended around day 16–17. Viable only for a burst worker |
| Supabase Free | 500 MB, shared CPU | **Rejected.** Projects pause after a week of low activity, which would silently stop job pickup |
| Vercel Hobby | Static hosting | **Rejected for this product.** Section 4 of Vercel's terms restricts Hobby to personal, non-commercial use and all commercial usage requires Pro |
| Cloudflare Pages | Unlimited static requests, commercial use allowed | **Accepted only as an optional CDN/wrapper**; putting the SPA behind a different origin from the API would need a proxy function, so same-origin Caddy on the VM is simpler |
| Cloudflare Workers | 100k requests/day, **10 ms CPU per request** | **Rejected.** Fastify, Prisma and the worker cannot run in 10 ms CPU slices without a rewrite |
| GitHub Actions cron | Free minutes for public repositories, 5-minute minimum interval | **Fallback only** (see below). Scheduled workflows are disabled after 60 days of repository inactivity and cron runs are delayed at peak times |

### Why the VM is the only option that keeps jobs working

`apps/worker/src/index.ts` runs `runLoop()` per concurrency slot: it claims a job,
executes it, and otherwise sleeps `WORKER_POLL_MS`. A second timer runs
`maintenance()` every 30 s, which starts `SCHEDULED` campaigns whose `scheduledAt`
has passed. On a platform that sleeps, that 30 s clock simply stops: scheduled
campaigns stay `SCHEDULED` and queued discovery rows stay `QUEUED` with no error
anywhere, which is exactly the silent break to avoid.

Crash recovery is already safe on one box: `requeueStaleJobs()` re-queues any job
stuck in `RUNNING` for more than 10 minutes, so a worker restart or a reboot does
not strand work. Claims use `updateMany` guarded on `status = 'QUEUED'`, so a
second worker instance cannot double-send.

### Step 1 — Account and VM

Oracle requires a mobile number and a credit/debit card for identity
verification. The card is not charged while you stay inside Always Free; a $300
30-day trial credit exists but is separate and expires, so do not build on it.
Create the instance in your **home region** (Always Free resources are only free
there), and note that A1 capacity is often short — retry other availability
domains.

| Setting | Value |
| --- | --- |
| Shape | `VM.Standard.A1.Flex` (Arm) |
| OCPU / memory | 2 / 12 GB (the whole Always Free allowance, one instance) |
| Image | Canonical Ubuntu 24.04 (ships PostgreSQL 16) |
| Boot volume | 50 GB (minimum), leaving ~150 GB of the 200 GB allowance |
| Networking | Assign a public IPv4 address; add your SSH public key |

Open 80 and 443 in **both** places: the VCN security list (ingress TCP 80/443
from `0.0.0.0/0`) and the host firewall, because OCI's Ubuntu images ship with
`iptables` rules that reject everything except SSH:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

Outbound port 25 is blocked on OCI by default. That does not matter here: the app
sends mail through the Resend HTTP API, never SMTP.

### Step 2 — Runtime and database

```bash
sudo apt update && sudo apt install -y git postgresql postgresql-contrib caddy curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs        # Node 22 satisfies the >=20 engine field
sudo -u postgres psql -c "CREATE USER mantis WITH PASSWORD 'replace-me';"
sudo -u postgres psql -c "CREATE DATABASE mantis OWNER mantis;"
```

`npm run db:generate:pg` produces the Prisma client for `linux-arm64`; Prisma
ships that engine, so the ARM shape needs no workaround.

### Step 3 — Deploy the application

```bash
sudo mkdir -p /opt/mantis && sudo chown $USER /opt/mantis
git clone https://github.com/vedant2011-byte/mantis-grid-.git /opt/mantis && cd /opt/mantis
npm ci --include=dev              # dev deps are required: tsx runs the API and worker
npm run db:generate:pg
npm run db:deploy:pg              # prepare-postgres.mjs + migrate deploy
npm run db:seed                   # 4 plans + feature flags, no customer data
npm run build --workspace @grid/web   # -> apps/web/dist
```

Create `/opt/mantis/.env` (root-owned, `chmod 600`, never committed):

```
NODE_ENV=production
DATABASE_URL=postgresql://mantis:replace-me@127.0.0.1:5432/mantis?schema=public
PORT=8787
SESSION_SECRET=<openssl rand -hex 32>
APP_URL=https://203.0.113.10.sslip.io
WEB_ORIGIN=https://203.0.113.10.sslip.io
API_URL=https://203.0.113.10.sslip.io
COOKIE_SECURE=true
DEV_EXPOSE_TOKENS=false
BILLING_DEV_MODE=false
LOG_LEVEL=info
WORKER_POLL_MS=1500
WORKER_CONCURRENCY=2
```

`sslip.io` resolves `<ip>.sslip.io` to that IP with no DNS account, which is what
lets Caddy obtain a real Let's Encrypt certificate without buying a domain. All
three URLs must be **identical** here: `assertSameOrigin` compares the browser's
`Origin` against `WEB_ORIGIN`/`APP_URL`, so a mismatch produces 403 on every
action.

### Step 4 — Services

`/etc/systemd/system/mantis-api.service`:

```ini
[Unit]
Description=Mantis Grid API
After=network.target postgresql.service
[Service]
WorkingDirectory=/opt/mantis
EnvironmentFile=/opt/mantis/.env
ExecStart=/usr/bin/node node_modules/tsx/dist/cli.mjs apps/api/src/server.ts
Restart=always
RestartSec=3
User=mantis
[Install]
WantedBy=multi-user.target
```

`mantis-worker.service` is the same file with
`ExecStart=/usr/bin/node node_modules/tsx/dist/cli.mjs apps/worker/src/index.ts`
and `After=… mantis-api.service`.

```bash
sudo useradd -r -s /usr/sbin/nologin mantis && sudo chown -R mantis /opt/mantis
sudo systemctl daemon-reload && sudo systemctl enable --now mantis-api mantis-worker
sudo journalctl -u mantis-api -u mantis-worker -f
```

Uploads and the email outbox are written to `uploads/` under the working
directory, which on a VM is real disk — no object storage needed.

### Step 5 — Caddy (TLS, SPA fallback, same-origin API)

`/etc/caddy/Caddyfile`:

```caddyfile
203.0.113.10.sslip.io {
  encode zstd gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:8787
  }
  handle {
    root * /opt/mantis/apps/web/dist
    try_files {path} /index.html
    file_server
  }
}
```

```bash
sudo systemctl reload caddy
```

`try_files {path} /index.html` is the SPA fallback `BrowserRouter` needs for deep
links, and because `/api` is served from the same origin there is no `vercel.json`
rewrite, no CORS and no third-party cookie problem in this topology.

### Step 6 — Verify the live stack

```bash
curl -s https://203.0.113.10.sslip.io/api/health        # status ok, database up
API_URL=https://203.0.113.10.sslip.io npm run verify:api -- you@example.com '<password>'
npm run verify:flows -- https://203.0.113.10.sslip.io
npm run verify:security -- you@example.com '<password>' https://203.0.113.10.sslip.io
```

`verify-api.mjs` reads its target from `API_URL` (its arguments are email and
password only), which is why the prefix is required; `verify-flows.mjs` takes the
base URL as its first argument and `verify-security.mjs` as its third.

Register through the site first, then promote your account:
`cd /opt/mantis && sudo -u mantis npx tsx scripts/promote-admin.ts you@example.com`.

### Step 7 — Backups

```bash
sudo -u postgres pg_dump -Fc mantis > /var/backups/mantis-$(date +%F).dump
```

Keep a cron entry with retention, and copy dumps off the VM (the 200 GB allowance
is not a backup). `docs/DATABASE.md` has the restore procedure and the credit
ledger reconciliation query.

### Residual risks, stated plainly

- **Idle reclamation.** Oracle may reclaim an Always Free instance whose CPU,
  network and (Arm) memory all stay below 20% for 7 days. A poll-only worker can
  look idle. Keep backups, watch for the reclaim notice, and restore the instance
  if it happens; a small periodic maintenance job counts as activity.
- **You own the server.** OS patches, PostgreSQL upgrades, TLS renewal (Caddy
  handles it) and disk monitoring are yours. This is the price of ₹0.
- **One box, no redundancy.** A reboot or host failure takes the API and worker
  down together; `requeueStaleJobs()` recovers the jobs on restart.
- **A1 capacity** is frequently unavailable in popular regions.

### Fallback if a card cannot be used

Static SPA on Cloudflare Pages, API on Koyeb Free, PostgreSQL on Neon Free, and
the worker driven by a GitHub Actions schedule every 5 minutes. This **is** a
compromise and must be described as one: Neon's 100 CU-hours cap fits a burst
worker only, Actions cron adds 5–15 minutes of latency to campaign starts and
queue pickup, the workflow is disabled after 60 days of repository inactivity,
and it needs a bounded `--drain` mode added to `apps/worker`. Do not present it as
equivalent to the VM.

## Render: API, worker and PostgreSQL

`render.yaml` in the repository root is a Blueprint for the three backend
resources. Create them with **Render Dashboard → New → Blueprint → select the
repository**.

| Resource | Type | Plan used in the blueprint |
| --- | --- | --- |
| `mantis-db` | PostgreSQL 16, 256 MB | `basic-256mb` (~$6/month) |
| `mantis-api` | Web service, `npm ci --include=dev && npm run db:generate:pg` then `node node_modules/tsx/dist/cli.mjs apps/api/src/server.ts` | `starter` ($7/month) |
| `mantis-worker` | Background worker, same build, `node node_modules/tsx/dist/cli.mjs apps/worker/src/index.ts` | `starter` ($7/month) |

Two facts decide the plan rather than a preference:

- **Background workers have no free tier on Render.** A free *web* service also
  spins down after 15 minutes idle, which stops the worker's job loop.
- **Free Render PostgreSQL expires 30 days after creation**, has no backups and
  no managed connection pooling, so it cannot hold customer data.

The blueprint generates `SESSION_SECRET` and sets `NODE_ENV=production`,
`COOKIE_SECURE`, `DEV_EXPOSE_TOKENS=false` and `BILLING_DEV_MODE=false`. `APP_URL`,
`WEB_ORIGIN` and `API_URL` are `sync: false`: set them after the Vercel URL exists,
then redeploy.

**The build must generate the PostgreSQL client.** The repository's default Prisma
schema is SQLite for local development, so the build command runs
`npm run db:generate:pg`. Without it the deployed API starts against a SQLite URL
that does not exist.

After the first deploy, run these once in the API service shell:

```bash
npm run db:deploy:pg       # prepare-postgres.mjs, then prisma migrate deploy
npm run db:seed            # 4 plans + feature flags, no customer data
npx tsx scripts/promote-admin.ts you@example.com   # the account must already be registered
```

`db:deploy:pg` regenerates `schema.postgres.prisma` from the canonical SQLite
schema before migrating, so the deployed schema cannot drift from
`schema.prisma`. `scripts/promote-admin.ts` uses `prisma.user.update`, so it fails
if the address has not signed up yet: register first, then promote.

Then verify:

```bash
curl -s https://<api-host>/api/health          # status ok, database up
API_URL=https://<api-host> node scripts/verify-api.mjs you@example.com '<password>'
node scripts/verify-flows.mjs https://<api-host>
node scripts/verify-security.mjs you@example.com '<password>' https://<api-host>
```

Register the provider webhooks against the public API host when keys exist:
`https://<api-host>/api/webhooks/resend` and `/api/webhooks/razorpay`.

Uploads and the email outbox are written to local disk, which is ephemeral on
Render: attach a persistent disk to the API service, or accept that the outbox is
diagnostic only (the authoritative delivery state is in the database).

## Vercel: web frontend

Import the same repository and configure exactly this:

| Setting | Value |
| --- | --- |
| Root directory | repository root (the monorepo root, not `apps/web`) |
| Framework preset | Vite |
| Install command | `npm ci --include=dev` |
| Build command | `npm run build --workspace @grid/web` |
| Output directory | `apps/web/dist` |
| Production branch | `master` |

No frontend environment variable contains a secret. The client calls the API at
the relative path `/api`, so the browser must reach the API **on the same origin**
as the page — otherwise every request hits Vercel and 404s, and a cross-site cookie
would also be blocked as third-party. Add the proxy rewrite in
`vercel.json` at the repository root, replacing the host with the Render URL:

```json
{
  "rewrites": [
    { "source": "/api/:path*", "destination": "https://mantis-api.onrender.com/api/:path*" },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```

The second rewrite is the SPA fallback: the client uses `BrowserRouter`, so a deep
link such as `/pipeline` has no file on disk. Static assets are still served
first, and the `/api` rule is listed above it, so API traffic never falls through
to `index.html`. Replace `mantis-api.onrender.com` with the hostname Render prints
for the API service — Render appends a suffix when the name is taken, so read the
value from the dashboard rather than assuming it.

Because the rewrite is transparent to the browser, the session cookie stays
first-party and `WEB_ORIGIN`/`APP_URL` must be the Vercel production URL. Then:

1. Deploy a preview, open it, and confirm `https://<preview>/api/health` returns
   `status: ok` (this proves the rewrite reaches the API).
2. Sign up, sign in, reload a deep link such as `/pipeline` (SPA fallback), and
   confirm the session survives the reload.
3. Promote to production and set `APP_URL`, `WEB_ORIGIN` and `API_URL` on Render
   to the production URLs, then redeploy the API.

## Cost summary

### Recommended: ₹0

| Item | Monthly |
| --- | --- |
| Oracle Cloud Always Free — 2 OCPU / 12 GB ARM VM running Caddy, the API, the worker and PostgreSQL 16 | $0 |
| TLS certificate (Let's Encrypt via Caddy) | $0 |
| Hostname (`<ip>.sslip.io`, no DNS account) | $0 |
| **Total** | **₹0** |

Staying inside the allowance is what keeps it free: one instance, 2 OCPU and
12 GB in total, 200 GB of block storage, 10 TB of egress a month, resources in
your home region. Exceeding any of those starts billing, so never add a second A1
instance beyond the allowance.

### Paid alternative: split topology

Use this only for managed PostgreSQL, no server maintenance and no
idle-reclamation risk. It is the stack `render.yaml` describes.

### Smallest always-on paid size

| Item | Monthly |
| --- | --- |
| Render API web service (Starter) | $7 |
| Render background worker (Starter) | $7 |
| Render PostgreSQL (256 MB) | $6 |
| Vercel static hosting | $0 |
| **Total** | **~$20/month** |

Nothing here has been created or charged: no Render or Vercel account is connected
to this workspace, and spending requires your approval.
