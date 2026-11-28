# Known limitations

State as of 28 November 2026, after the completion pass (see
`docs/TASK_LEDGER.md`). Every item is a real constraint of the code in this
repository, not a guess. Items were removed when the underlying gap was closed.

## Data and discovery

1. **OpenStreetMap Overpass is unreliable.** It is free and keyless with no
   service level. Discovery falls back to Photon and records which provider
   failed in the search's provider summary. `/api/health` reports it `LIVE`
   because the probe is a single trivial query.
2. **Photon reports identity and location only.** It never returns a website or
   phone, so its records are stored `UNKNOWN`, are excluded from "no website"
   searches, and cannot produce website signals.
3. **No review data without Google Places.** OSM has no ratings or review counts,
   so review thresholds can only be satisfied with `GOOGLE_MAPS_API_KEY`.
4. **Photon radius filtering is approximate** (1.25× the requested radius). A
   business just outside the radius can be excluded; a nearby one can be included.
5. **De-duplication is heuristic.** Domain, phone and fuzzy-name-plus-distance
   matching will merge some similarly named neighbours and keep some true
   duplicates (for example two branches of a chain) separate. There is no manual
   merge or un-merge UI.
6. **Discovery is bounded by provider tags.** A business absent from OSM cannot be
   discovered at all unless it is imported.

## Product behaviour

7. **Pipeline drag-and-drop is verified by pointer, not by touch.**
   `scripts/browser-check.mjs` performs a real mouse drag (press, move, release)
   in Chromium and asserts the stage persists on the server with a
   `STAGE_CHANGED` activity. Touch devices synthesise a different drag gesture;
   on a phone the reliable path is the stage selector on the lead page, because
   HTML5 drag-and-drop does not start from a finger drag without a polyfill.
8. **The assistant in deterministic mode is intent-based**, not conversational: it
   recognises discovery, campaign performance, saved leads, score explanation,
   pitch drafting and credit balance, and otherwise lists what it can do. With
   `GEMINI_API_KEY` the model path is enabled, but it has not been exercised here.
9. **Mobile tables scroll horizontally** inside their card instead of reflowing
   into stacked cards. No page-level horizontal overflow was observed.
10. **WhatsApp is outbound only.** Approved template messages can be sent through
    the Cloud API; inbound messages, delivery receipts and reply tracking are not
    implemented.
11. **Refunds are credit refunds, not provider refunds.** An admin can reverse a
    credit spend (`POST /api/admin/refunds/:transactionId`), but no Razorpay refund
    API call is made; refunds must be issued in the Razorpay dashboard.
12. **Email verification is not enforced.** Unverified accounts can use the
    product; the header states "Email unverified".
13. **Team invitations need a mail provider.** The invitation record and token work
    without one, but the link has to be copied from the API response in
    development (`DEV_EXPOSE_TOKENS`).

## Infrastructure

14. **SQLite is the default for local development.** The schema avoids enums and
    arrays so PostgreSQL is a generation step. PostgreSQL 16.4 has now been run:
    see item 15.
15. **The PostgreSQL deployment was verified against a self-hosted staging
    cluster, not a managed provider.** PostgreSQL 16.4 on 127.0.0.1:5432 was
    initialised from the official binaries, migrated, seeded and exercised by the
    integration suite, the smoke script, the flow script and both worker job
    types. Connection pooling through a provider proxy (PgBouncer, Neon pooled
    URLs), server-side TLS, and provider-specific backup tooling were not
    exercised.
16. **No Redis.** The queue is a durable `Job` table with leases and retry backoff.
    It is adequate for a few workers; there is no dead-letter queue or priority
    scheduling.
17. **Uploads and the email outbox are on local disk** (`uploads/`), so a
    multi-instance deployment needs a shared volume or an object-storage adapter.
18. **Rate limits are coarse.** A global 400 requests/minute per IP plus 20
    discovery runs/minute and login/reset limits. There is no per-workspace
    discovery quota beyond credits and the plan's daily search cap.
19. **No audit-log retention or export.** `AuditLog`, `Notification` and
    `EmailEvent` grow without pruning.
20. **No CI pipeline.** `npm run typecheck`, `npx vitest run` and `npm run build`
    are run manually.
21. **The browser suite is a script, not a test framework.**
    `scripts/browser-check.mjs` drives a real Chromium through Playwright and
    covers the pipeline drag plus responsive overflow on seven routes. Playwright
    is not a project dependency (it downloads its own browser build), so the
    script has to be installed before use: `npm i -D playwright && npx playwright
    install chromium`.

## Security notes

22. **`POST /api/credits/adjust-dev`** can mint credits for a workspace OWNER when
    `BILLING_DEV_MODE=true` and `NODE_ENV` is not production. It is intentionally
    unreachable in production and from the UI.
23. **CSRF relies on a same-origin check plus `SameSite=Lax`**, not per-request
    tokens. Adequate for the current cookie design; revisit before adding
    cross-site embedding.
24. **No third-party penetration test.** The matrix in `docs/QA_REPORT.md` covers
    the checks listed there only.

## Integrations that require credentials

Nothing below is simulated. Until the key exists the feature is visibly
unavailable (see `docs/INTEGRATIONS.md`).

| Feature | Env var | Behaviour without it |
| --- | --- | --- |
| AI planning, pitches, assistant | `GEMINI_API_KEY` | deterministic parser, templates and intent router, labelled as such |
| Email delivery | `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` | campaigns build and preview; launch, test and schedule disabled; nothing marked sent |
| WhatsApp | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | channel shown as not configured; sending blocked |
| Payments | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | development simulation only, refused in production |
| Google Places discovery | `GOOGLE_MAPS_API_KEY` | provider listed but not configured |
| Error tracking | `SENTRY_DSN` | no remote error reporting; `/api/health` reports `errorReporting: none` |

25. **No provider has been exercised against a live account in this environment.**
    The integration code paths, signature verification and refusal behaviour are
    implemented and tested; the successful-provider paths are not.
26. **No deployment has been performed.** No hosting target or domain was provided;
    see `docs/PRODUCTION_READINESS.md` for the go-live checklist.
