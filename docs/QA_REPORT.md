# QA Report

Date: 28 November 2026
Scope: full browser walkthrough, discovery QA, security matrix, product-quality pass on the running development stack (API `127.0.0.1:8787`, worker, web `127.0.0.1:5173`, SQLite via Prisma).
Account: `asha@gridtest.dev` (owner of "Meridian Growth", platform admin).

> A second pass completed later the same day closed four product gaps and one
> tenancy defect, and added an automated API suite. See
> **Second pass — completion work** at the end of this report for the current
> verification numbers.

Everything below was executed against the running application. Where a check could not be performed it is listed under **Not tested** rather than marked as passing.

## Final verification

| Check | Command | Result |
| --- | --- | --- |
| All typechecks (shared, core, api, worker, web) | `npm run typecheck` | pass (exit 0) |
| Automated tests | `npx vitest run` | 14/14 pass |
| Production frontend build | `npm --workspace @grid/web run build` | pass, built in 17.4s |
| API health | `GET /api/health` | `status: ok`, `database: up`, environment `development` |
| Web dev server | `GET /` | 200 |

## Routes exercised in the browser

| Route | Result |
| --- | --- |
| `/login` | renders, sign-in works, redirects to intended page |
| `/dashboard` | real metrics (8 discovered, 1 saved, 380 credits, provider health, charts, recent searches/campaigns) |
| `/find-leads` | brief, plan preview (industry/city/website filter/limit/signals), credit estimate, recent searches |
| `/find-leads/:id` | live progress, results table, filters, provider summary, empty state, export |
| `/map` | 24 plotted pins, score/signal/website filters, list, drawer |
| `/leads` | table, stage filter, score filter, export link, empty state for filter with no matches |
| `/leads/:id` | score breakdown, reasoning, stage change, activity, signals, contacts, tasks, notes |
| `/pipeline` | columns with counts, drag instructions, stage totals |
| `/contacts` | honest empty state ("nothing is labelled verified unless a verification service confirmed it") |
| `/assistant` | conversation history, deterministic labelling, tool log, new message answered |
| `/campaigns` | list, provider banner, "New campaign" dialog (name/channel/subject/body/recipients) |
| `/campaigns/:id` | created from the dialog, recipient table, disabled Send test/Launch with reason |
| `/credits` | balance, granted/used lifetime, price list, ledger |
| `/billing` | plans, "Razorpay not configured / development mode" notice, payments |
| `/integrations` | every provider shown with server-read status and the env var required |
| `/settings` | workspace save (ICP/offer persisted and verified through the API), team, scoring, security |
| `/admin` | overview metrics, users, jobs |
| `/admin/users`, `/admin/jobs` | real platform data |
| `/does-not-exist` | 404 page with "Back to dashboard" |
| Sign out | session cleared, `/leads` then redirects to `/login?next=%2Fleads` |

## Discovery QA

Live runs performed through the UI and the HTTP API (real providers, no fixtures):

| Brief | Result |
| --- | --- |
| cafes in Pune (4 leads) | 4 real Pune cafés (Cafe Good Luck, Cafe Vanah, Cafe Pondi, Cafe La Montagna), 20 credits |
| cafes in Pune (6 leads) | before the fallback fix, 6 unusable rows named "Restaurant" located abroad — see bugs 2 and 3 |
| dentists in Mumbai, no website (6 leads) | Overpass timed out, Photon found 16 candidates, all rejected because Photon does not report website data → 0 results, 0 credits charged, explanation shown |
| dentists in Bengaluru, no website (5 leads) | same honest outcome, 0 credits |
| cafes in Pune (earlier session) | 8 results, 40 credits, NO_WEBSITE signals and scores 74/68 |

- De-duplication: same-domain and same-phone duplicates merge; different branches of the same brand at different coordinates are correctly kept separate (observed with two Cafe Coffee Day entries from Photon).
- Missing vs unknown: Photon records are stored as `UNKNOWN` and are excluded from a "no website" filter instead of being reported as having no website. Overpass records with no website tag are `MISSING` and carry a NO_WEBSITE signal.
- Credits: charged per saved result only (4 results = 20 credits; 0 results = 0 credits); the estimate shown before running matched the charge.
- Timeouts: a stalled Overpass endpoint can no longer hold the run (see bug 1).

## Security matrix (executed against the live API)

| Test | Result |
| --- | --- |
| Fresh non-admin account → `GET /api/admin/overview` | 403 FORBIDDEN |
| Non-admin → foreign lead `GET /api/leads/:id` | 404 |
| Non-admin → foreign campaign `GET /api/campaigns/:id` | 404 |
| Non-admin → `POST /api/leads/save` with a foreign business | 403 "not discovered by this workspace" |
| Non-admin → `POST /api/campaigns` with a foreign lead id | 400 INVALID_LEADS (previously 500) |
| Forged Razorpay verification payload | rejected (422 validation; no credits granted) |
| Unauthenticated `GET /api/leads` | 401 |
| Cross-site `Origin` on a state-changing request | 403 CSRF |
| Login brute force (14 attempts) | 401 ×12 then 429 |
| Client-side credit mutation | `POST /api/credits/adjust-dev` is OWNER-only, requires `BILLING_DEV_MODE`, and is refused when `NODE_ENV=production`; not reachable from the UI |
| Secrets in production bundle | none; only the literal env-var name `RESEND_API_KEY` appears (in UI copy) |
| `GET /.env` on the dev server | returns the SPA shell, not the file |
| CSV formula injection | exported phone `+917821088665` is written as `'+917821088665` |

## Bugs found and fixed

1. **Discovery could hang for minutes.** `fetchWithTimeout` only covered response headers; Overpass bodies took 75s and 163s. Added a JSON body deadline and closed the mirror loop at a total budget. A run that took 4m13s now completes in ~52s.
2. **Photon returned HTTP 400** for OSM tag values it does not recognise. It now retries the query without `osm_tag` instead of discarding the provider.
3. **Photon's untagged fallback ignored the location**, returning restaurants in Colombia and Cuba for "restaurants in Pune", which were stored and charged as leads. Results are now filtered by distance from the requested centre and generic labels are rejected. The seven affected business rows and their six search results were deleted; the ledger entries for that run were left intact.
4. **Progress frozen at 12%** for the whole provider phase. Progress now advances per provider query (`discovering_1_of_2`, …).
5. **Recent searches showed estimated credits as spent** and printed the status twice. Rows now show "N results · N credits used" for completed runs and "~N credits estimated" otherwise, with the status shown once.
6. **Empty results claimed "No results match these filters"** even with no filters applied and providers that had returned candidates. The page now explains what happened, states that nothing was charged, and lists each provider's found count, latency and error.
7. **Business drawer said "No website on record"** for records whose website status is unknown. It now says "Website not reported by this provider".
8. **Lead score breakdown rendered "2300% weight 9000"** because components were multiplied by 100 twice. Components are shown 0–100 with weighted contribution in points.
9. **Campaign creation with a lead from another workspace returned 500** with code INTERNAL. It now returns 400 `INVALID_LEADS`.
10. **Assistant could not answer "how many credits do I have left?"** and replied with generic help. Added a credits intent; it now answers from the ledger ("380 credits left · 120 used · last three movements").
11. **Mojibake campaign title** from an earlier curl test (`Pune cafes � first touch`) corrected to an em dash.

## Product-quality observations resolved

- Mobile (390×844): no horizontal page overflow on map and leads; the table scrolls inside its container; the sidebar becomes a drawer with an overlay and a close control.
- Unavailable integrations are visible and named (dashboard, campaigns, billing, integrations, settings).
- No dead "pretend" buttons found: Send test and Launch are disabled with the reason shown; Export is disabled when there are no rows; Analyse website is disabled when no website exists.

## Not tested

- Pipeline drag-and-drop: would require a pointer drag gesture; the stage select on the lead page was tested and persists, and the pipeline renders correct stage counts.
- CSV/XLSX upload through the import dialog (the import pipeline and export path were exercised, the file picker was not).
- Team invitations, email verification link and password-reset email: no mail provider is configured, so no message can be delivered.
- Campaign send and provider webhooks: blocked by design without `RESEND_API_KEY`.
- Payments: no Razorpay keys; only the refusal path was tested.
- WhatsApp delivery, Google Places discovery, Gemini output: no credentials.
- Browsers other than Chromium.

## Notes

- Screenshots taken through the preview tool include a "Freebuff" badge in the top-left corner; that overlay belongs to the preview browser, not to Mantis Grid.
- One transient failure was caused by Vite hot-reload state (the "New campaign" dialog did not open until a full reload). It did not reproduce after reloading and is not a product defect, but it is worth knowing when testing a dev server.
- `/api/health` reports Overpass as `LIVE` because its probe is a tiny query; full discovery queries still time out intermittently (see KNOWN_LIMITATIONS).

---

# Second pass — completion work

Scope: close the product gaps recorded in the first pass, fix anything found while
doing it, and add automated coverage. Same running stack; no deployment.

## Gaps closed

| Gap (first pass) | Change | Proof |
| --- | --- | --- |
| Contacts could not be created by hand | `POST/PATCH/DELETE /api/contacts`; add/edit/delete dialog on `/contacts`; manual rows carry `orgId` and are the only editable ones | Created through the browser, then deleted; API checks below |
| No bulk CRM operations | `POST /api/leads/bulk` for stage, tag, owner and delete, workspace-scoped, atomic, with an activity row per lead | Integration test + live `verify-api.mjs` |
| Leads table had no pagination controls | Server-driven `page`/`pageSize` with real totals and previous/next controls | `total`, page 1 → 2 rows, page 2 → remainder |
| Campaign scheduling existed only in the schema | `POST /api/campaigns/:id/schedule` and `/unschedule`; worker already launched due `SCHEDULED` campaigns; refused without a provider | Live check returns 400 `PROVIDER_NOT_CONFIGURED` and leaves the campaign a draft |
| PostgreSQL required hand-editing the schema | `scripts/prepare-postgres.mjs` derives `schema.postgres.prisma`; `db:validate:pg`, `db:generate:pg`, `db:deploy:pg`; initial migration generated offline | `npm run db:validate:pg` passes |
| `SENTRY_DSN` was documented but unused | `packages/core/src/observability.ts` posts real events to the DSN store endpoint with parsed stack frames, throttled to 20/min, no-op without a DSN | Unit-level: no DSN → no request; `/api/health` exposes `errorReporting` |

## Defect found and fixed

1. **Cross-tenant contact disclosure in `GET /api/contacts`.** The handler built
   `where` with `OR: [{ orgId }, { orgId: null }]` and then spread a second `OR`
   for the search term, which **replaced** the tenancy clause. Any workspace that
   had saved the same business could read a contact another workspace had added
   to it. Tenant scope now sits in an `AND` clause. Covered by an integration test
   that saves one business in two workspaces and asserts the second one's search
   returns nothing.

## Automated coverage added

`apps/api/test/api.integration.test.ts` — 18 tests against the real Fastify app
and a throwaway SQLite database (`packages/core/prisma/test-api.db`, reset per run,
providers disabled):

- registration grant, session cookie, `/api/auth/me`, logout invalidating the token
- unauthenticated 401, foreign-origin 403, non-admin 403 on `/api/admin/overview`
- foreign lead 404, foreign bulk update 404, foreign contact create/edit/delete 404
- cross-tenant contact search isolation, contact edit/delete by the owner
- bulk stage/tag/delete with activity records, unknown stage 422, pagination totals
- campaign foreign-lead 400 `INVALID_LEADS`, launch/schedule refused without a provider,
  past schedule 422, campaign left as a draft
- credit idempotent replay, over-spend rejection, ledger endpoint agreement
- workspace settings validation, second workspace creation and switching

`scripts/verify-api.mjs` — 14 live checks against a running server (pagination,
contact CRUD, bulk tag, unknown stage, foreign delete, schedule refusal, health).

## Verification results

| Check | Command | Result |
| --- | --- | --- |
| Typecheck (5 projects) | `npm run typecheck` | pass |
| Test suite | `npx vitest run` | 32/32 pass (18 API + 14 engine) |
| Production build | `npm --workspace @grid/web run build` | pass, 23.5s |
| PostgreSQL schema | `npm run db:validate:pg` | valid |
| Live API smoke test | `node scripts/verify-api.mjs` | 14/14 |
| API health | `GET /api/health` | `status: ok`, database up |

## Browser checks in this pass

- `/leads`: select-all and row checkboxes work; the bulk bar appears with stage,
  tag, delete and clear controls, and Export becomes enabled with a count.
- `/contacts`: the empty state, the "Add contact" dialog, its lead selector
  (populated from real saved leads), and a full create through the UI, which
  closed the dialog and refreshed the list to 1 contact with
  `syntax valid` status. The created row was then removed through the API so the
  workspace is left with no test contacts.
- No console errors were produced by either page.

## Caveats from this pass

- Vite hot-reload left the page in a stale state twice after editing a component
  with local state (the dialog did not open until a full reload). This matches the
  note in the first pass and is a dev-server artifact, not a product defect.
- The campaign scheduling control is rendered but disabled while no email provider
  is configured, so the successful schedule path was exercised only at the API
  refusal boundary; the worker's launch of a due campaign was not run.
- PostgreSQL migration execution, live provider calls, Sentry ingestion and
  deployment remain unverified — see `docs/PRODUCTION_READINESS.md`.

## Third pass — final execution (28 November 2026)

This pass replaced every "offline verified" claim it could with an executed one.
Environment: Windows, Node 24.18.1, PostgreSQL 16.4 (official binaries, local
cluster), Chromium 131 via Playwright.

### PostgreSQL

| Step | Command | Result |
| --- | --- | --- |
| Cluster | `initdb` + `postgres -p 5432` | PostgreSQL 16.4 ready |
| Schema | `prisma migrate deploy` | `20261128000000_init_postgres` applied |
| Objects | `information_schema` / `pg_indexes` | 43 tables, 102 indexes |
| Seed | `tsx packages/core/prisma/seed.ts` | 4 plans + feature flags |
| Integration suite | `TEST_DATABASE_URL=… vitest run apps/api/test` | 18/18 (database reset by replaying the migration) |
| Smoke | `node scripts/verify-api.mjs` | 13/13 |
| Flows | `node scripts/verify-flows.mjs` | 41/41 |
| Ledger | reconciliation query from `docs/DATABASE.md` | no imbalance rows |
| Worker | real `SEARCH_RUN` + `CAMPAIGN_SEND_BATCH` | both `SUCCEEDED` |

### Defects found and fixed in this pass

| # | Defect | Fix |
| --- | --- | --- |
| 1 | An unsupported import file (`.txt`) surfaced as HTTP 500 because `importLeads` threw a plain `Error` | `ImportError` in `packages/core/src/exportImport.ts`; `POST /api/import` maps it to 422 with code `IMPORT_INVALID` |
| 2 | The integration suite could not run against PostgreSQL at all: global setup always built a SQLite file while the workers pointed elsewhere, so 16/18 tests failed with "table does not exist" | `TEST_DATABASE_URL` support in `vitest.config.ts` and `apps/api/test/global-setup.ts`, which resets PostgreSQL with `prisma migrate reset` |

### Operational note discovered by testing

Prisma stores `DateTime` as `timestamp(3)` without time zone in UTC. A hand-written
`UPDATE … SET "scheduledAt" = now() - interval '1 minute'` stores *local* time and
a scheduled campaign silently never comes due. Documented in `docs/DATABASE.md`
with the UTC form.

### Browser

`scripts/browser-check.mjs` drives a real Chromium:

- real pointer drag of a pipeline card between stages, persisted server-side with
  a `STAGE_CHANGED` activity (21/21 checks including this one);
- seven routes at 820×1180 and 390×844 with no page-level horizontal overflow;
- no console errors.

### Not run

Provider success paths (no credentials), hosted PostgreSQL features (TLS,
pooling, provider backups), load/soak, and deployment (no target).

## Fourth pass — independent re-verification (28 November 2026)

Everything in sections 1–3 was re-run from scratch rather than assumed, on the
same machine (Node 24.18.1, PostgreSQL 16.4, Chromium 131) with the development
API and worker restarted from source.

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | exit 0 |
| Unit + integration (SQLite) | `npx vitest run` | 32/32 |
| Integration (PostgreSQL) | `TEST_DATABASE_URL=… npx vitest run apps/api/test` | 18/18 |
| PostgreSQL objects | `psql` on `mantis_staging` | 43 tables, migration `20261128000000_init_postgres` finished, 4 plans |
| Data flows | `node scripts/verify-flows.mjs` | 41/41 |
| Browser | `node scripts/browser-check.mjs` | 21/21 |
| Security | `node scripts/verify-security.mjs` (new) | 23/23 |

### Defect found and fixed in this pass

No API response carried a `nosniff` or framing header. `apps/api/src/app.ts` now
sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and
`Permissions-Policy` in an `onSend` hook for every response (including errors),
and adds `Strict-Transport-Security` when `NODE_ENV=production`. The header is
asserted by the new security script, so a regression fails a check.

### Two probe bugs worth recording (not application defects)

An early version of the security probe reported a cross-tenant campaign failure
and an unverified credit balance: the payload used `leadIds` instead of
`savedLeadIds` with a one-character name, and the balance is returned at the top
level of `/api/credits`. Both were corrected in the script; the application
refused the requests correctly (`400 INVALID_LEADS`, unchanged balance).

### Operational note

`prisma generate` fails with `EPERM` on Windows while the API or worker holds the
query-engine DLL. Stop those processes before regenerating, otherwise the client
can be left on the previous schema provider — after the PostgreSQL suite here the
client was regenerated cleanly and the dev stack restarted on SQLite with
`/api/health` reporting `database: up`.

The browser script must run from the directory where Playwright is installed
(`/tmp/e2e` in this environment), because Node resolves the bare `playwright`
import from the script's own location and ignores `NODE_PATH`.
