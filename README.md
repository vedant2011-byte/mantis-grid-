# Mantis Grid

AI-assisted B2B sales intelligence: describe who you want to sell to, run live business discovery, score the results with explainable evidence, and work them through a pipeline and outreach campaigns.

This repository is a working monorepo — API, worker, database and UI. There is no mocked dashboard: every number in the interface is computed from records this application stored.

## Stack

| Layer | Choice |
| --- | --- |
| Web | React 18, Vite, TypeScript, Tailwind, React Router, TanStack Query |
| API | Fastify (Node + TypeScript), REST, Server-Sent Events for job progress |
| Worker | Separate Node process consuming a durable database-backed job queue |
| Data | Prisma. SQLite for local development, PostgreSQL for production (see `docs/DEPLOYMENT.md`) |
| Auth | First-party sessions: scrypt password hashes, opaque hashed session tokens in an httpOnly cookie |
| Discovery | OpenStreetMap Overpass (primary), Photon POI search (fallback), Google Places (key-gated), CSV/XLSX import |
| AI | Google Gemini when `GEMINI_API_KEY` is set; deterministic parsers, heuristics and templates otherwise |
| Email | Resend (key-gated); without a key messages go to a local outbox and are recorded as **not sent** |
| Billing | Razorpay orders + HMAC signature verification + signed webhooks; simulated payments only in development |

## Quick start

```bash
npm install
npm run setup        # prisma generate + db push + seed
npm run dev          # api :8787, web :5173, worker
```

Open http://127.0.0.1:5173 and create an account. New workspaces receive 500 credits.

Useful commands:

```bash
npm run typecheck          # all packages and apps
npm test                   # 32 tests: engine units + API integration (real DB)
npm run build              # typecheck + production web build
npm run db:validate:pg     # validate the generated PostgreSQL schema
npm run db:status:pg       # migration state on PostgreSQL
npm run verify:api -- you@example.com 'your-password'   # live API smoke test
npm run verify:flows -- http://127.0.0.1:8787            # import/export, campaigns, invites, reset
npm run verify:browser     # real Chromium drag + responsive checks (needs Playwright)
npm run verify:security    # auth walls, CSRF, tenant isolation, payment forgery, headers
npx tsx scripts/promote-admin.ts you@example.com        # grant platform admin locally
```

Run the integration suite against PostgreSQL instead of SQLite (it replays the
migration files, so point it at a disposable database):

```bash
TEST_DATABASE_URL='postgresql://user:pass@host:5432/mantis_test?schema=public' npx vitest run apps/api/test
```

Database commands:

```bash
npm run db:prepare:postgres   # derive schema.postgres.prisma from the canonical schema
npm run db:generate:pg        # generate the client for PostgreSQL
npm run db:deploy:pg          # apply migrations/ to PostgreSQL
```

## Environment

Copy `.env.example` to `.env`. Only `DATABASE_URL` and `SESSION_SECRET` are required for local use. Everything else is optional and the UI labels each integration as not configured until its key exists.

Missing keys never silently degrade into fake behaviour:

- No `RESEND_API_KEY` → campaigns cannot launch; a launch attempt returns `PROVIDER_NOT_CONFIGURED`.
- No `GEMINI_API_KEY` → the planner, pitch writer and assistant run deterministic code and say so.
- No Razorpay keys → checkout is simulated in development only and refused in production.

## What is implemented

- Registration, login, logout, email verification tokens, password reset, invitations, workspace switching.
- Roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) enforced by the API on every org-scoped request.
- Contact management: add, edit and remove named people on saved leads, side by side with provider-sourced contacts (which stay read-only).
- Natural-language search planning with an editable spec, credit estimate, then a worker-run discovery with live progress over SSE.
- Provider de-duplication (domain, phone, fuzzy name + distance), website fetching and analysis, evidence-based buying signals.
- Explainable 0–100 lead score (ICP 25%, signals 20%, opportunity 20%, contact 20%, confidence 15%) with per-component reasoning and history.
- Lead pipeline with drag-and-drop stage moves, notes, tasks, owners, deal values and tags.
- Paginated lead table with bulk stage, tag, owner and delete operations; every change writes an activity record.
- Contacts with honest email status (`SYNTAX_VALID` — never shown as verified unless a verifier confirmed it).
- Campaigns with template preview, test sends, scheduling, launch/pause/resume/cancel, suppression list and provider webhook events.
- Credit ledger with atomic, idempotent charges and refunds; plan purchase verification; admin credit adjustment.
- Admin console: users, organizations, providers, job queue, audit log, plans, feature flags.
- CSV/XLSX import and CSV/XLSX export.

## Known limitations

- Positions and review counts are only as good as the discovery provider. OpenStreetMap has no review data; a review threshold can only be satisfied through Google Places.
- Photon reports identity and location only, so those records are stored with website status `UNKNOWN` rather than being labelled "no website".
- The public Overpass endpoint is intermittently unavailable; discovery falls back to Photon and records which provider failed in each search's provider summary.
- No external credentials are configured in this workspace, so AI, email, WhatsApp, payments and Google Places remain gated.

## Documentation

| File | Contents |
| --- | --- |
| `docs/ARCHITECTURE.md` | Layers, data flow, key decisions |
| `docs/SECURITY.md` | Auth, authorization, request integrity, secrets |
| `docs/DATABASE.md` | Schema map, PostgreSQL migration, backups, recovery |
| `docs/INTEGRATIONS.md` | Every provider, env vars, webhook setup, verification steps |
| `docs/DEPLOYMENT.md` | Topology, environment, worker, health checks, rollback |
| `docs/PRODUCTION_READINESS.md` | What is verified, what is not, go-live checklist |
| `docs/QA_REPORT.md` | Browser, discovery and security test results |
| `docs/KNOWN_LIMITATIONS.md` | Honest list of current constraints |
| `docs/TASK_LEDGER.md` | Durable record of the completion pass |
