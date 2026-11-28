# Deployment

## Topology

| Piece | Runs on |
| --- | --- |
| `apps/web` | Static hosting (Vercel, Netlify, S3 + CDN) after `npm run build` |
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
node scripts/verify-api.mjs you@example.com '***'   # 14 live checks
```

Then walk one real workflow in the browser (register → discovery → save a lead → add a contact → campaign draft). Provider-dependent steps need their keys; see `docs/INTEGRATIONS.md`.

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
node scripts/verify-api.mjs you@example.com '<password>'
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

## Cost summary at the smallest always-on size

| Item | Monthly |
| --- | --- |
| Render API web service (Starter) | $7 |
| Render background worker (Starter) | $7 |
| Render PostgreSQL (256 MB) | $6 |
| Vercel static hosting | $0 |
| **Total** | **~$20/month** |

Nothing here has been created or charged: no Render or Vercel account is connected
to this workspace, and spending requires your approval.
