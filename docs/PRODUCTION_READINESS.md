# Production readiness

Assessment of the application as it exists on 28 November 2026, after the final
execution pass recorded in `docs/TASK_LEDGER.md`.

**It has not been deployed.** The source is published to
`https://github.com/vedant2011-byte/mantis-grid-.git` (`master`, 3 commits), but no
hosting account, domain or database credential was provided, and no hosting
provider with a Node process and a background worker is authorised from this
environment. Everything below is what is verified on this machine, on a real
PostgreSQL server, and what remains before serving customers.

## Verified in this environment

| Area | Evidence |
| --- | --- |
| All TypeScript projects compile | `npm run typecheck` → exit 0 |
| Automated tests (SQLite) | `npx vitest run` → 32/32 (14 engine, 18 API integration) |
| Automated tests (PostgreSQL 16.4) | `TEST_DATABASE_URL=… npx vitest run apps/api/test` → 18/18 |
| Production frontend build | `npm --workspace @grid/web run build` → pass |
| API health on PostgreSQL | `GET /api/health` → `status: ok`, `database: up` |
| Live endpoint smoke test | `node scripts/verify-api.mjs` → 13/13 |
| Data-flow verification | `node scripts/verify-flows.mjs` → 41/41 |
| Browser verification | `node scripts/browser-check.mjs` → 21/21 |
| PostgreSQL migration executed | `migrate deploy` applied `20261128000000_init_postgres`; 43 tables, 102 indexes, 4 seeded plans |
| PostgreSQL schema reset by migrations | The integration suite resets PostgreSQL with `prisma migrate reset`, replaying the migration files |
| Credit ledger integrity on PostgreSQL | `CreditAccount.balance` = `SUM(CreditTransaction.amount)`; no results were produced by the reconciliation query |
| Worker job lifecycle | Real `SEARCH_RUN` (Overpass/Photon, 30 results, 51s) and `CAMPAIGN_SEND_BATCH` jobs claimed, executed, completed |
| Scheduled campaign execution | Manual-channel campaign scheduled via the API → worker maintenance started it → batch completed → campaign `COMPLETED` |
| Pipeline drag-and-drop | Real Chromium pointer drag moved a card between stages, persisted server-side with a `STAGE_CHANGED` activity |
| CSV import | 3-row file imported, missing-name row skipped and reported |
| CSV/XLSX export | Real CSV with formula-injection neutralisation; XLSX is a valid ZIP container |
| Invitations | Invite → token lookup → register into the inviting workspace → role change → removal |
| Email verification | Token accepted once, replay refused, account marked verified |
| Password reset | Reset accepted, old password refused, new password works, prior sessions invalidated |
| Rate limits | 20 discovery runs/minute; 12 logins/minute; 6 resets/minute; global 400/minute |
| Tenant isolation | Integration tests: foreign lead 404, foreign bulk op 404, foreign contact 404, cross-tenant contact list empty |
| Role enforcement | A `VIEWER` cannot create a campaign (403) |
| CSRF | Foreign `Origin` on a state-changing request → 403 |
| Admin separation | Non-admin owner → 403 on every `/api/admin/*` route |
| Responsive layout | No page-level horizontal overflow on 7 routes at 820×1180 and 390×844 |
| No console errors | Clean console across the walkthrough |
| No secrets in the client bundle | Production build contains no key material |
| Live security probe | `npm run verify:security` → 23/23: anonymous 401s, cross-origin 403, admin 403, cross-tenant 404, forged payment/webhook rejection, `.env` not served |
| Response hardening | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` on every API response (HSTS in production) |

## Not verified (blocking a responsible launch)

| Item | Why | What to run |
| --- | --- | --- |
| Email delivery and webhooks | No `RESEND_API_KEY` / signing secret | One real send + one delivered webhook |
| Payments | No Razorpay keys | One real test-mode checkout and one captured webhook |
| AI output | No `GEMINI_API_KEY` | One plan, one pitch, one assistant turn |
| Google Places discovery | No key | A review-threshold search |
| WhatsApp | No Meta credentials | One approved template message |
| Sentry | No DSN | One deliberate error in staging |
| Hosted PostgreSQL | Only a self-hosted 16.4 cluster was available | Provider TLS, pooling and backup tooling |
| Deployment itself | No target, domain or hosting credentials | `docs/DEPLOYMENT.md` |
| Redis | Not required by the design (the queue is a database table) | Add only if throughput demands it |
| Load and soak behaviour | No load generator run | k6 or autocannon against staging |
| Touch drag-and-drop | HTML5 drag needs a pointer; not exercised on a touch device | Manual check on a phone, or the lead page stage selector |

## Required production environment

```
NODE_ENV=production
DATABASE_URL=postgresql://…        # with sslmode=require
SESSION_SECRET=<32+ random bytes>  # the API refuses to start otherwise
APP_URL=https://app.example.com
WEB_ORIGIN=https://app.example.com
API_URL=https://api.example.com
COOKIE_SECURE=true
DEV_EXPOSE_TOKENS=false
BILLING_DEV_MODE=false
```

Optional but recommended: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`,
`GEMINI_API_KEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`, `GOOGLE_MAPS_API_KEY`, `SENTRY_DSN`, `LOG_LEVEL=info`.

The API fails fast on a weak `SESSION_SECRET` or `DEV_EXPOSE_TOKENS=true` in
production, which is intentional.

## Deployment shape

The API and the worker are long-running Node processes. They cannot be served from
a static host or from a serverless worker platform that has no background
processes: the worker owns discovery, campaign sending and scheduled launches, and
without it nothing is queued or sent.

| Piece | Needs | Notes |
| --- | --- | --- |
| `apps/web` | static hosting + SPA fallback | `npm run build` → `apps/web/dist` |
| `apps/api` | Node 20+ web service, `npm run start:api` | health probe `/api/health` |
| `apps/worker` | Node 20+ background process, `npm run start:worker` | same environment as the API |
| Database | managed PostgreSQL | run `npm run db:deploy:pg` then `npm run db:seed` |
| Uploads | shared volume or object storage | campaign outbox, imports |

All four processes can also run on one always-on VM (Caddy + API + worker +
PostgreSQL), which is what the ₹0 target does; the split above applies to managed
platforms.

## Go-live checklist

1. **Database.** Provision PostgreSQL, run migrations and the seed, then confirm
   `SELECT COUNT(*) FROM "Plan"` returns four plans.
2. **Secrets.** Set every variable in the host's secret store, never in the repo.
   Verify `GET /api/health` reports `errorReporting` as expected.
3. **API process.** `npm run start:api` behind TLS, with a `/api/health` probe.
4. **Worker process.** `npm run start:worker`, at least one instance, sharing the
   same `DATABASE_URL`.
5. **Web.** Build and upload `apps/web/dist`, serve with SPA fallback, and proxy
   `/api/*` to the API origin so cookies stay first-party.
6. **Admin bootstrap.** `npx tsx scripts/promote-admin.ts <email>` for the first
   operator, then verify `/api/admin/overview` returns 200 for them and 403 for
   another account.
7. **Smoke test.** Run `npm run verify:api -- <account> <password>` and
   `npm run verify:flows -- https://api.example.com` against production.
8. **Webhooks.** Register the Resend and Razorpay endpoints, send test events,
   and confirm they land in `WebhookEvent` with `PROCESSED`.
9. **Backups.** Enable platform snapshots plus a nightly `pg_dump`; store them off
   the database host; record a restore drill in the runbook.
10. **Monitoring.** Alert on `/api/health` non-200, on `Job` rows stuck `RUNNING`
    for more than ten minutes, and on worker restarts.

## Operational risks accepted today

- **Discovery depends on a volunteer Overpass instance.** During verification it
  timed out at 25s and Photon supplied the results instead. Funding Google Places
  is the mitigation.
- **Single database for the queue.** Adequate for a few workers; Redis/BullMQ
  would be needed for high throughput or priority scheduling.
- **Audit, notification and webhook tables grow without pruning.** Add a retention
  job before volume makes it a problem.
- **Uploads are on local disk.** Multi-instance deployments need a shared volume
  or an object-storage adapter.
- **No email-verification enforcement.** Unverified accounts can use the product
  by design; the banner states it.
- **Manual SQL must use UTC.** Prisma writes `timestamp` columns in UTC; a
  hand-written `now()` shifts by the session offset. See `docs/DATABASE.md`.

## Rollback

1. Redeploy the previous API and web artifact (keep the last two builds tagged).
2. Migrations are forward-only; if a migration must be undone, restore the
   pre-migration snapshot and replay the ledger check in `docs/DATABASE.md`.
3. Stop the worker to halt outbound sends before rolling back worker code.
4. Credit and payment rows are never deleted on rollback; fix discrepancies with
   an `ADJUSTMENT` entry through the admin console so the audit trail survives.

## Deployment artifacts prepared (not applied)

`render.yaml` describes the three backend resources (API web service, background
worker, PostgreSQL 16) with the PostgreSQL client generated at build time, a
`/api/health` probe and Render-generated `SESSION_SECRET`. `docs/DEPLOYMENT.md`
now records the exact Render and Vercel settings, the one-off migration/seed/admin
commands, the mandatory `/api/*` rewrite on Vercel (the client calls a relative
path) and the verification commands to run against the public URLs.

None of it has been applied: no Render or Vercel account is connected, and the
smallest always-on stack costs about $20/month (API $7 + worker $7 + database $6)
because Render has no free background worker and its free PostgreSQL expires after
30 days. That spend needs explicit approval.

There is also a **₹0 option**: one Oracle Cloud Always Free Ampere VM (2 OCPU,
12 GB) running Caddy, the API, the worker and PostgreSQL 16 as systemd services.
No code changes are needed, because the SPA is served from the same origin as
`/api`. `docs/DEPLOYMENT.md` documents it step by step along with the free tiers
that were rejected (Render, Koyeb, Railway, Fly, Neon, Supabase, Vercel Hobby,
Cloudflare Workers, Actions cron) and why. Its residual risks — idle reclamation,
you own the OS, one box with no redundancy — are recorded there rather than
hidden.

## Verdict

The application is **feature-complete for the workflows it advertises**, it runs
on PostgreSQL with the migrations and seed applied, and its authorization, credit
accounting, worker execution and provider gating are verified. It is **not
production-verified** in exactly two dimensions: every paid provider integration
(no credentials were available) and deployment to a real host (no target was
provided). Complete those, then serve customers.
