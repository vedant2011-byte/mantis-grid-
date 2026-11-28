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
