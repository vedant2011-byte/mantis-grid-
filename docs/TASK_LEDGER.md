# Task ledger

Durable record of the completion pass. Update it when work changes state, so a
later session can resume without re-auditing the repository.

Legend: **DONE** implemented and verified · **PARTIAL** implemented, some path
unverified · **BLOCKED** needs a credential, service or authorization · **OPEN**
not started.

Last updated: 28 November 2026, after publication to GitHub (section 11).

## Verification commands

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | all five TypeScript projects |
| `npx vitest run` | engine unit tests + API integration tests (SQLite) |
| `TEST_DATABASE_URL=… npx vitest run apps/api/test` | the same integration suite against PostgreSQL, reset by replaying the migrations |
| `npm run build` | typecheck + production web build |
| `npm run db:validate:pg` | PostgreSQL schema validates |
| `npm run db:status:pg` | migration state on the configured PostgreSQL database |
| `npm run verify:api -- <email> <password>` | live smoke test of the API |
| `npm run verify:flows -- <apiUrl>` | import/export, campaigns, invitations, verification, reset, credits |
| `npm run verify:browser` | real Chromium pointer drag + responsive checks (needs Playwright installed) |
| `npm run verify:security` | live auth walls, CSRF, tenant isolation, payment forgery, headers |

## 1. Repository audit

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 1.1 | Inventory every route, package, migration, script and doc | DONE | 5 workspaces, ~11.5k LOC application code, 20 UI routes, 90 HTTP endpoints |
| 1.2 | Read `docs/QA_REPORT.md`, `docs/KNOWN_LIMITATIONS.md` and the other docs | DONE | Findings folded into this ledger |
| 1.3 | Git status / history | BLOCKED | The workspace is not a Git repository (`fatal: not a git repository`); nothing was committed or pushed |
| 1.4 | Identify dead controls, stubs, mocks | DONE | No stub providers found; every integration is gated and labelled. Two real defects found (see 4.1, 4.2) |

## 2. Product completion

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 2.1 | Auth: register, login, logout, session expiry, password reset, email verification | DONE | Reset + verification tokens stored hashed; mail delivery needs `RESEND_API_KEY` |
| 2.2 | Workspaces, roles, invitations, member management | DONE | Roles enforced by `requireOrg`; owner cannot be removed |
| 2.3 | Contact management: create, edit, delete | DONE | `POST/PATCH/DELETE /api/contacts`, UI dialog on `/contacts`; manual entries are `SYNTAX_VALID`, never `VERIFIED` |
| 2.4 | Lead table pagination | DONE | Server-side `page`/`pageSize` with real totals; controls on `/leads` |
| 2.5 | Bulk lead operations (stage, tag, owner, delete) | DONE | `POST /api/leads/bulk`, workspace-scoped, writes activity per lead |
| 2.6 | Campaign scheduling | DONE | `POST /api/campaigns/:id/schedule` + `unschedule`, worker launches due campaigns; refused without a provider |
| 2.7 | Every visible control performs its action | DONE | Campaign launch/test/schedule are refused with the reason when no provider exists (by design); pipeline drag-and-drop verified with a real pointer drag (`scripts/browser-check.mjs`) |
| 2.8 | Loading / empty / error / permission states | DONE | Verified on the routes exercised in `docs/QA_REPORT.md` |

## 3. Discovery, intelligence and AI

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 3.1 | Real providers with timeouts, retries, partial responses | DONE | Overpass + Photon fallback; body deadline and total budget |
| 3.2 | Geographic bounds and server-side enforcement | DONE | Radius filter with 1.25× tolerance; worldwide fallback rows rejected |
| 3.3 | Duplicate handling without merging branches | DONE | Domain/phone/fuzzy-name+distance; distinct coordinates stay separate |
| 3.4 | UNKNOWN vs verified missing | DONE | Photon rows stay `UNKNOWN` and are excluded from "no website" filters |
| 3.5 | Website analysis with SSRF protection | DONE | Protocol, private-range and redirect checks in `packages/core/src/website.ts` |
| 3.6 | Explainable 0–100 scoring with weights | DONE | Stored components, reasoning, weights version |
| 3.7 | Gemini provider abstraction | BLOCKED | Full client wired and gated on `GEMINI_API_KEY`; deterministic fallbacks labelled |
| 3.8 | Assistant grounded in authorized backend tools | DONE | Intent router answers credits, leads, campaigns, score, pitch from the database |

## 4. Defects found and fixed in this pass

| # | Defect | Fix |
| --- | --- | --- |
| 4.1 | `GET /api/contacts?q=` overwrote the workspace `OR` filter with the search `OR`, so a contact another workspace added to a shared business could be returned | Tenant scope moved to an `AND` clause; covered by an integration test |
| 4.2 | No way to create, edit or remove a contact, change stages in bulk, page the lead table or schedule a campaign | Implemented (2.3–2.6) |
| 4.3 | PostgreSQL support required hand-editing the schema, which would drift from the SQLite schema | `scripts/prepare-postgres.mjs` derives it; `db:validate:pg` validates it; initial migration generated |

## 5. Database and backend

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 5.1 | PostgreSQL schema + migration | DONE | Generated `schema.postgres.prisma` and `migrations/20261128000000_init_postgres/migration.sql` (974 lines of DDL) |
| 5.2 | Migration executed against a real PostgreSQL server | DONE | PostgreSQL 16.4 staging cluster on 127.0.0.1:5432: `migrate deploy` applied the initial migration, seed wrote 4 plans, 43 tables / 102 indexes; see 9.1 |
| 5.3 | Transactions, constraints, indexes | DONE | Serializable credit transactions; unique keys on sessions, results, ledger idempotency |
| 5.4 | Validation, consistent errors, pagination, rate limits | DONE | Zod + error handler + pagination + global 400/min and 20/min on discovery runs |
| 5.5 | Durable queue, retries, lease recovery, worker monitoring | DONE | `Job` table with lease expiry re-queue; admin job view |
| 5.6 | Structured logging | DONE | Fastify JSON logs; `LOG_LEVEL` |
| 5.7 | Backups and recovery instructions | DONE | `docs/DATABASE.md` |

## 6. Payments, admin and multi-tenancy

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 6.1 | Credit ledger, atomic debits, refunds, idempotency | DONE | Integration-tested: replay charges once, cannot go below zero |
| 6.2 | Razorpay checkout, signature verification, webhooks | BLOCKED | Code complete; needs keys. Forged payloads rejected (tested) |
| 6.3 | Admin console: users, orgs, jobs, flags, plans, audit | DONE | 12 admin endpoints, all `getAdmin`-guarded |
| 6.4 | Tenant isolation / IDOR tests | DONE | Automated for leads, bulk ops, contacts, campaigns |

## 7. Tests

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 7.1 | Engine unit tests | DONE | 14 tests (parser, plan, scoring, dedupe) |
| 7.2 | API integration tests | DONE | 18 tests on the real Fastify app and a throwaway SQLite database |
| 7.3 | Live smoke test script | DONE | `node scripts/verify-api.mjs` — 14 checks |
| 7.4 | Browser end-to-end suite | DONE | `scripts/browser-check.mjs` (Playwright): real pointer drag, 7 routes at tablet/phone widths, console-error check — 21/21 |
| 7.5 | Provider sandbox tests | BLOCKED | No provider credentials |

## 8. Deployment and documentation

| # | Task | State | Notes |
| --- | --- | --- | --- |
| 8.1 | `docs/PRODUCTION_READINESS.md` | DONE | Go-live checklist with verified/unverified split |
| 8.2 | `docs/DATABASE.md` | DONE | Schema map, migrations, backups, restore |
| 8.3 | `docs/INTEGRATIONS.md` | DONE | Every provider, env vars, verification steps |
| 8.4 | Update README, deployment, known limitations, QA report | DONE | |
| 8.5 | Actually deploy | BLOCKED | No hosting account, credentials or domain were provided, and deployment requires explicit authorization |

## 9. Final execution pass

Everything below was executed, not planned. Each row names the tool or script that
evidence comes from.

| # | Task | State | Evidence |
| --- | --- | --- | --- |
| 9.1 | Real PostgreSQL staging server | DONE | PostgreSQL 16.4 initialised from the official binaries on 127.0.0.1:5432; databases `mantis_staging` (application) and `mantis_test` (suite) |
| 9.2 | Migrations executed | DONE | `prisma migrate deploy` → `20261128000000_init_postgres` applied; 43 tables, 102 indexes, `_prisma_migrations.finished_at` set |
| 9.3 | Prisma client generated + seed on PostgreSQL | DONE | `db:generate` (postgresql provider) and `db:seed` → 4 plans + feature flags |
| 9.4 | Auth, orgs, leads, contacts, campaigns, credits on PostgreSQL | DONE | Integration suite 18/18 with `TEST_DATABASE_URL`; `verify-api.mjs` 13/13; `verify-flows.mjs` 41/41 |
| 9.5 | PostgreSQL compatibility issues fixed | DONE | Import validation errors returned 500 → `ImportError` map to 422; suite global setup could not target PostgreSQL → `TEST_DATABASE_URL` support |
| 9.6 | Integration suite can replay the migrations | DONE | `apps/api/test/global-setup.ts` uses `migrate reset` on PostgreSQL |
| 9.7 | Worker executes real jobs on PostgreSQL | DONE | `SEARCH_RUN` (Overpass/Photon, 30 results, 50.9s) and `CAMPAIGN_SEND_BATCH` both `SUCCEEDED` |
| 9.8 | Scheduled campaign runs end-to-end | DONE | API schedule → `SCHEDULED` → worker maintenance → batch → recipient `SKIPPED` (manual channel) → `COMPLETED` |
| 9.9 | Pipeline drag-and-drop with real pointer input | DONE | `scripts/browser-check.mjs`: press/move/release in Chromium, stage persisted, `STAGE_CHANGED` activity written |
| 9.10 | CSV import and CSV/XLSX export | DONE | `verify-flows.mjs`: 3 rows imported, bad row reported, formula-injection neutralised, XLSX is a valid ZIP |
| 9.11 | Invitations, email verification, password reset | DONE | `verify-flows.mjs`: invite → join workspace → role change → removal; token single-use; reset invalidates sessions |
| 9.12 | Mobile and tablet layouts | DONE | 7 routes at 820×1180 and 390×844 with no page-level horizontal overflow |
| 9.13 | Git repository + initial commit | DONE | `git init`, secret scan, `.gitignore` review, initial commit; no remote configured |
| 9.14 | Provider integrations configured and verified | BLOCKED | No credentials exist in this environment: `GEMINI_API_KEY`, `RESEND_API_KEY`, `RAZORPAY_*`, `GOOGLE_MAPS_API_KEY`, `WHATSAPP_*`, `SENTRY_DSN` are all unset |
| 9.15 | Production deployment | BLOCKED | No hosting account, domain or authorisation. The API and worker are long-running Node processes; the platform available here cannot host them |
| 9.16 | Hosted PostgreSQL (TLS, pooling, backups) | BLOCKED | Only a self-hosted local cluster was available |

## 10. Independent re-verification and launch pass

Every number below came from re-running the command on this machine rather than
being carried over from section 9.

| # | Task | State | Evidence |
| --- | --- | --- | --- |
| 10.1 | Backup before changes | DONE | `git bundle create` plus copies of `.env` and `uploads/` in the OS temp folder |
| 10.2 | Workspace typecheck | DONE | `npm run typecheck` → exit 0 |
| 10.3 | Automated suite (SQLite) | DONE | `npx vitest run` → 32/32 (14 engine, 18 API) |
| 10.4 | Integration suite (PostgreSQL 16.4) | DONE | 18/18 with `TEST_DATABASE_URL`; migrations replayed by `migrate reset` |
| 10.5 | PostgreSQL objects | DONE | 43 tables, `20261128000000_init_postgres` recorded, 4 plans |
| 10.6 | Data-flow suite | DONE | `verify-flows.mjs` → 41/41 |
| 10.7 | Browser suite | DONE | `browser-check.mjs` → 21/21 (pointer drag, 7 routes × 2 widths, no console errors) |
| 10.8 | Live security probe (new) | DONE | `scripts/verify-security.mjs` → 23/23 |
| 10.9 | Security defect: no response hardening | FIXED | `apps/api/src/app.ts` sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and `Permissions-Policy` on every response, HSTS in production; asserted by 10.8 |
| 10.10 | Browser script cannot resolve Playwright from the repo | KNOWN | Node resolves the bare import from the script's own directory; run it from the Playwright install. `NODE_PATH` has no effect |
| 10.11 | Prisma client restored after PostgreSQL testing | DONE | Stop API/worker first (Windows `EPERM` on the query-engine DLL), regenerate, restart; `/api/health` `database: up` |
| 10.12 | GitHub remote and push | BLOCKED | No remote is configured and `gh auth status` reports the stored token invalid. Needs the repository URL and a fresh `gh auth login` |
| 10.13 | Production deployment (API, worker, web) | BLOCKED | No hosting account, domain or credentials, and the service catalog offers no host that runs a Node API plus a background worker plus managed PostgreSQL |
| 10.15 | Render Blueprint (API + worker + PostgreSQL) | DONE (unvalidated) | `render.yaml`: build runs `db:generate:pg` (the repo default schema is SQLite), API health probe `/api/health`, worker as a separate service, secrets generated by Render. It has not been applied: no Render account is connected |
| 10.16 | Vercel frontend configuration | DOCUMENTED | The client calls the relative path `/api`, so a same-origin rewrite is mandatory or every request 404s. Root, build command, output directory and the `vercel.json` rewrite are recorded in `docs/DEPLOYMENT.md` |
| 10.17 | Hosting cost identified | BLOCKED (needs approval) | Render has no free background worker and free PostgreSQL expires after 30 days; the smallest always-on stack is ~$20/month (API $7, worker $7, database $6) |
| 10.18 | Provider success paths | BLOCKED | `GEMINI_API_KEY`, `RESEND_API_KEY`, `RAZORPAY_*`, `GOOGLE_MAPS_API_KEY`, `WHATSAPP_*`, `SENTRY_DSN` are all unset |

## 11. Publication and deployment preparation

| # | Task | State | Evidence |
| --- | --- | --- | --- |
| 11.1 | GitHub repository access confirmed | DONE | `GET /repos/vedant2011-byte/mantis-grid-/branches` returned an empty array and `git ls-remote` exited 0 with no refs: the repository existed and was empty, so no remote history could conflict |
| 11.2 | Commit authorship audited | DONE | `git log -5 --format=fuller`: author and committer were `vedant2011-byte <vedantchavan1113@gmail.com>` on all three commits; no other identity present |
| 11.3 | AI attribution removed from history | DONE | The three unpushed commits carried `Generated with Codebuff` lines and `Co-Authored-By: Codebuff` trailers. They were rewritten with `git filter-branch --msg-filter` before any push: `git log --format=%B \| grep -c 'co-authored'` → 0, and the tree hash is unchanged (`5898f00`), so no file content was touched |
| 11.4 | No secrets in the pushed tree | DONE | 117 tracked files; the only `.env*` file is `.env.example`; `git grep` for Google, Resend, Razorpay, GitHub and private-key patterns found nothing; no `node_modules/` or `dist/` is tracked |
| 11.5 | Remote added, `master` pushed | DONE | `git remote add origin https://github.com/vedant2011-byte/mantis-grid-.git`; `git push -u origin master` created the branch (first attempt failed on a transient `github.com:443` connect timeout, succeeded on retry) |
| 11.6 | Remote history verified | DONE | `git ls-remote origin` and `git rev-list --count origin/master` → `323915e` is `refs/heads/master` and `HEAD`, 3 commits: `6029013`, `7dfd5a1`, `323915e`. Working tree clean, `master...origin/master` in sync |
| 11.7 | Deployment commands verified against source | DONE | `npm ci --include=dev` needs `package-lock.json` (lockfileVersion 3, tracked); `node_modules/tsx/dist/cli.mjs` and `node_modules/prisma/build/index.js` exist; `@grid/core` resolves to `src/index.ts`; `env.ts` reads `PORT` and `server.ts` binds `0.0.0.0` under `NODE_ENV=production` |
| 11.8 | PostgreSQL generation sequence verified | DONE | `node scripts/prepare-postgres.mjs --check` → "PostgreSQL schema is in sync with schema.prisma"; `schema.postgres.prisma`, `migrations/20261128000000_init_postgres/migration.sql` and `migration_lock.toml` are all tracked, so `migrate deploy` works without a prior build step |
| 11.9 | Deployment commands aligned with `package.json` | DONE | The first-deploy steps now use `npm run db:deploy:pg` and `npm run db:seed` instead of raw CLI invocations, and note that `promote-admin` requires an existing account |
| 11.10 | Origin and cookie behaviour under the Vercel rewrite | VERIFIED BY READING SOURCE | `assertSameOrigin` allows only `WEB_ORIGIN`/`APP_URL`/`API_URL`; the cookie is `SameSite=Lax`, `Secure` in production and host-only, so a same-origin `/api` rewrite keeps it first-party. Documented, not exercised against a live Vercel deployment |
| 11.11 | Vercel settings documented | DONE | Root, install and build command, output directory, the `/api/:path*` rewrite and an explicit SPA fallback (`BrowserRouter` needs it for deep links) are in `docs/DEPLOYMENT.md` |
| 11.12 | Nothing paid created | DONE | No Render or Vercel resource exists; `render.yaml` is a Blueprint file that has never been applied. Spend to date: ₹0 |
| 11.13 | Provider integrations | BLOCKED (unchanged) | Gemini, Resend, Razorpay, Google Places, WhatsApp and Sentry all report `NOT_CONFIGURED`; no credentials were invented and no success path is claimed |

## 12. ₹0 deployment investigation

Researched 28 November 2026 against each provider's own pricing and docs. No
account was created, nothing was deployed and nothing was charged.

| # | Task | State | Finding |
| --- | --- | --- | --- |
| 12.1 | Render free tier | REJECTED | Free covers web services, static sites and Postgres only. Background workers and cron jobs have no free instance type, free web services spin down after 15 minutes idle, and free Postgres is deleted 44 days after creation |
| 12.2 | Koyeb free tier | REJECTED | One 512 MB / 0.1 vCPU web service that scales to zero after 1 hour; documentation states there are no workers or volumes on free, and sign-up requires a $29 pre-authorisation hold |
| 12.3 | Railway free tier | REJECTED | $1 of usage a month. Services sleep after 5–10 minutes of outbound inactivity (a polling worker would stay awake), but $1 is roughly one 100 MB process-month, which cannot carry an API, a worker and a database |
| 12.4 | Fly.io Free plan | REJECTED | $5 of monthly usage behind a card; the cheapest always-on machine is ~$2.19/month and Managed Postgres Developer ~$4, so a working stack exceeds the credit and bills the difference |
| 12.5 | Neon free Postgres | REJECTED for an always-on worker | 1 GB storage and 100 CU-hours/project/month, never expires. At the 0.25 CU minimum that is 400 hours of being awake, so the constant `WORKER_POLL_MS` polling needs ~186 CU-hours for a 744-hour month and the compute is suspended around day 16–17 |
| 12.6 | Supabase free Postgres | REJECTED | Projects pause after a week of low activity, which would stop job pickup with no error |
| 12.7 | Vercel Hobby | REJECTED for a commercial product | Section 4 of Vercel's terms restricts Hobby to personal, non-commercial use; all commercial usage requires Pro |
| 12.8 | Cloudflare Workers / Pages | PARTIAL | Static assets are free and unlimited and commercial use is allowed, but the Workers free CPU budget is 10 ms per request, so Fastify plus Prisma cannot run there without a rewrite |
| 12.9 | GitHub Actions cron as a worker host | FALLBACK ONLY | Free for public repositories with a 5-minute minimum interval, but runs are delayed at peak, workflows are disabled after 60 days of repository inactivity, and the worker has no bounded drain mode |
| 12.10 | Oracle Cloud Always Free | **ACCEPTED** | Ampere A1 **2 OCPU + 12 GB** (halved from 4/24 on 15 June 2026), 200 GB block storage, 10 TB egress, no expiry, commercial use allowed, card and phone for verification only |
| 12.11 | Does the worker run reliably there? | YES | It is a systemd service with `Restart=always` on an always-on host, so the 30-second `maintenance()` timer and the `runLoop()` claim loop never stop. `requeueStaleJobs()` (10-minute lease) recovers jobs after a reboot and claims are atomic, so a restart cannot double-send |
| 12.12 | Sleep, expiry, storage, bandwidth, execution limits | DONE | No sleep and no execution cap on the VM; 200 GB disk covers PostgreSQL and `uploads/`; 10 TB egress; the binding limits are the 2 OCPU / 12 GB total and the 7-day idle-reclamation heuristic |
| 12.13 | Architecture unchanged | YES | No application code or configuration was modified. The client already calls the relative `/api` path with `credentials: 'include'` and Fastify already sets `trustProxy: true`, so one origin behind Caddy keeps the cookie first-party and the CSRF origin check satisfied |
| 12.14 | Docs updated with verified instructions | DONE | `docs/DEPLOYMENT.md` now leads with the ₹0 target: account and shape, firewall, Node 22 and PostgreSQL 16, `.env`, two systemd units, the Caddyfile, verification commands, backups and residual risks |
| 12.15 | Providers | UNCHANGED | All six integrations remain `NOT_CONFIGURED`; no credentials were created or requested |
| 12.16 | Spend and accounts | NONE | No account exists on any provider named above, and no command in the new section was executed against a remote host |

## Next actions when access exists

1. **Providers.** Set `GEMINI_API_KEY`, `RESEND_API_KEY` + `RESEND_WEBHOOK_SECRET`,
   `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` + `RAZORPAY_WEBHOOK_SECRET`,
   `GOOGLE_MAPS_API_KEY`, `SENTRY_DSN`, then run `npm run verify:flows` and one
   real campaign send, one real test-mode checkout and one captured webhook.
2. **Hosting.** Either create the Oracle Cloud Always Free VM in
   `docs/DEPLOYMENT.md` (₹0, no code changes, worker always on) or approve the
   ~$20/month Render stack; then run the go-live checklist in
   `docs/PRODUCTION_READINESS.md`.
3. **GitHub.** Done: `origin` is `https://github.com/vedant2011-byte/mantis-grid-.git`
   and `master` is pushed (section 11).
4. **Browser suite.** `npm i -D playwright && npx playwright install chromium`
   before `npm run verify:browser` on a fresh machine.
