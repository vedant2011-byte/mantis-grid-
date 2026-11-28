# Integrations

Every provider below is implemented against its documented API. **None of them
has been exercised against a live account in this environment** — no credentials
are configured here — so each one is described as *gated* rather than working.
Nothing falls back to invented data: without a key the capability is refused and
the UI names the missing variable.

`GET /api/integrations` and the `/integrations` page read this state from the
server on every load.

## What is verified without credentials

| Behaviour | Evidence |
| --- | --- |
| `/api/health` reports each provider's state | `Resend`, `Gemini`, `Google Places`, `WhatsApp`, `Razorpay` all `NOT_CONFIGURED`, Overpass `LIVE` |
| Campaign launch/schedule/test refuse without a provider | `400 PROVIDER_NOT_CONFIGURED`, status `NOT_CONFIGURED` from the test send — never marked sent |
| Email verification, invitations and resets still issue tokens | `verify-flows.mjs`: token accepted once, replayed refused |
| Live discovery works with keyless providers | `SEARCH_RUN` on PostgreSQL returned 30 results via Photon when Overpass timed out at 25s |
| Forged webhook signatures are rejected | Integration tests |

Once a key exists, run:

```bash
npm run verify:flows                    # assertions on the gating and the data flows
# then one real provider exercise each:
#   - a campaign send to your own address + a delivered webhook
#   - a Razorpay test-mode checkout + a captured webhook
#   - one assistant turn and one plan with the model attribution shown
#   - a review-threshold Places search
#   - one deliberate 500 with SENTRY_DSN set
```

## Discovery (no key required)

| Provider | Env | Behaviour |
| --- | --- | --- |
| OpenStreetMap Overpass | `OVERPASS_URL`, `ENABLE_OVERPASS` | Primary discovery. Keyless, volunteer-run, intermittently slow; the client enforces a per-query body deadline and a total run budget. |
| Photon (Komoot) | none | Fallback POI search. Returns identity and location only, so records are stored with `websiteStatus = UNKNOWN` and are excluded from "no website" filters. |
| Google Places | `GOOGLE_MAPS_API_KEY` | Adds review counts and ratings. Billed by Google. Listed as `NOT_CONFIGURED` until the key exists. |

To verify discovery after adding a key: run a search whose result depends on the
provider (for a review threshold, only Places can satisfy it) and check
`providerSummary` on the search detail page.

## Google Gemini (AI)

- Env: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.0-flash`).
- Code: `packages/core/src/ai.ts` (`generateJson`, `geminiContents`).
- Used by: search planning, pitch generation, the assistant, and campaign copy.
- Without a key: the deterministic parser, template copy and intent router run,
  and every surface labels the output `heuristic-v1` / "deterministic".
- Server-side only; the key never reaches the browser bundle.
- Calls use structured JSON output, a request timeout, and one retry. Token usage
  and latency are stored on `AgentRun`.

Verify: set the key, ask the assistant "which of my saved leads should I call
first?", and check that the conversation page shows model attribution instead of
the deterministic label.

## Resend (transactional + campaign email)

- Env: `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`.
- Code: `sendEmail` in `packages/core/src/mailer.ts`; batching in
  `packages/core/src/campaignSender.ts`.
- Without a key: messages are written to `uploads/outbox`, recorded as
  `NOT_CONFIGURED`, and campaign Launch/Send test/Schedule are disabled with the
  reason shown. Nothing is ever marked `SENT`.
- Delivery state changes only from webhooks, never from the send call alone.

Webhook: `POST /api/webhooks/resend`

1. In Resend, add the endpoint `${API_URL}/api/webhooks/resend`.
2. Copy the signing secret into `RESEND_WEBHOOK_SECRET` (Svix format, `whsec_…`).
3. The handler verifies `svix-id`, `svix-timestamp` (5-minute tolerance) and
   `svix-signature` against the raw body, ignores duplicates by `svix-id`, and
   maps `email.delivered`, `email.bounced`, `email.complained`, `email.opened`.
   Bounces and complaints add the address to the suppression list.

Verification: send a test copy to yourself, confirm it arrives, then confirm the
campaign page shows `delivered` only after the webhook arrives.

## WhatsApp Cloud API

- Env: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.
- Code: `sendWhatsApp` in `packages/core/src/mailer.ts`.
- Gated the same way as email: the `WHATSAPP` channel shows "not configured" and
  refuses to launch. Only template messages approved in the Meta console can be
  delivered; inbound webhooks and reply tracking for WhatsApp are **not**
  implemented (see `docs/KNOWN_LIMITATIONS.md`).

## Razorpay (billing)

- Env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`,
  `BILLING_DEV_MODE` (development only).
- Flow: `POST /api/billing/checkout` creates a Razorpay order server-side;
  `POST /api/billing/verify` checks the HMAC signature of
  `order_id|payment_id` before granting credits; `POST /api/webhooks/razorpay`
  independently applies `payment.captured` / `payment.failed`.
- Credits are granted exactly once per payment (`idempotencyKey = payment:<id>`),
  and the payment row is the source of truth — the browser's claim is never
  trusted.
- Without keys in production, checkout is refused. In development,
  `POST /api/billing/simulate` is available, labelled simulated, and the API
  refuses it when `NODE_ENV=production`.

Webhook setup: add `${API_URL}/api/webhooks/razorpay`, set the secret, subscribe to
`payment.captured` and `payment.failed`. Signature is HMAC-SHA256 over the raw
body; the raw body is preserved by a custom content-type parser.

## Sentry (error reporting)

- Env: `SENTRY_DSN` (optional), `APP_RELEASE` (optional release tag).
- Code: `packages/core/src/observability.ts`. Unhandled 5xx errors in the API and
  failed worker jobs are posted to the DSN's store endpoint with the documented
  `X-Sentry-Auth` header, including parsed stack frames and request/job context.
- Throttled to 20 events per minute per process so an error loop cannot amplify
  itself; reporting failures are swallowed.
- Without a DSN nothing is sent, and `/api/health` reports
  `"errorReporting": "none"`.

Verify: set a DSN, hit an endpoint that throws (for example with a temporarily
corrupted `DATABASE_URL` in a staging copy) and confirm the event appears.

## CRM and file integrations

CSV/XLSX import and export are implemented in-process (`packages/core/src/exportImport.ts`),
including formula-injection neutralisation on export. There is no HubSpot,
Salesforce or Pipedrive connector; none is advertised in the UI.

## Adding a provider

1. Add the env var to `.env.example` and to `env` in `packages/core/src/env.ts`.
2. Add an entry to `providerHealth()` so `/api/health` and the UI show its state.
3. Implement the call behind a capability check; return `NOT_CONFIGURED` rather
   than a fake success.
4. If it has webhooks, verify the signature against the raw body and store the
   event id for idempotency.
5. Document it here and in `docs/KNOWN_LIMITATIONS.md` if any path remains gated.
