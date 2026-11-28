# Architecture

## Processes

```
apps/web      React SPA (Vite dev server proxies /api to the API)
apps/api      Fastify HTTP API, SSE stream for search progress
apps/worker   Long-running consumer of the durable job queue
```

`packages/shared` holds pure engines and contracts (Zod schemas, prompt parser, scoring, de-duplication) with no I/O, so they are testable in isolation. `packages/core` holds every side effect: database access, providers, credits, jobs, campaigns, mailer, AI adapters.

## Request lifecycle

1. The SPA calls `/api/*` with `credentials: include`. The API resolves the session cookie to a user and then resolves the active workspace from membership (`resolveActiveOrg`), never from a client-supplied org id alone.
2. Each route calls `requireOrg(req, minimumRole)`; `requireOrgAccess` loads the membership and enforces the role rank.
3. Handlers use `packages/core` services. Errors are mapped centrally: `ApiError`, Zod validation, insufficient credits (402), Prisma `P2002`/`P2025`.
4. State-changing requests must pass the same-origin check (`assertSameOrigin`), and cookies are `httpOnly`, `SameSite=Lax`.

## Job queue

There is no Redis in this environment. Instead `Job` rows are claimed with a lease:

- `enqueue` writes a `QUEUED` job with payload, attempt limit and run time.
- The worker claims rows atomically (`claim`), writes `progress`/`stage`, and completes or fails them.
- Failures record `lastError` and are retried up to `maxAttempts`; stale leases are requeued by the worker's scheduler.
- The search SSE endpoint reads the job row, so progress shown in the UI is the worker's real state.

Swapping in BullMQ later only requires a new implementation of the same enqueue/claim contract.

## Discovery pipeline

1. Parse the brief into a validated `SearchSpec` (Gemini if configured, deterministic parser otherwise).
2. Geocode the location (Nominatim), then build provider queries.
3. Run configured providers in parallel with a hard per-provider deadline; each provider's outcome (count, latency, error) is persisted.
4. De-duplicate on domain, phone and fuzzy name plus geographic distance.
5. Create or merge businesses without overwriting higher-confidence values, then fetch and analyse websites (capped per run).
6. Derive signals only from observed evidence; compute the explainable score; filter by the spec.
7. Spend credits per saved result inside a transaction, then store results and the provider summary.

## Scoring

`scoreLead` returns five components plus weighted values, a category and human-readable reasoning. Weights default to 25/20/20/20/15 and are editable per workspace (validated to sum to 1). Stored signals are never rewritten by a weight change.

## Money and credits

`ChargeCredits`/`grantCredits` write a ledger row with a running `balanceAfter` and an idempotency key, inside a transaction that also updates the account. Campaign, discovery and analysis operations all reference the row they charged for, so retries cannot double-charge.

Razorpay checkout creates a `Payment` row, then verifies the signature server-side before granting plan credits. The webhook path uses the same `applyPaidPayment` function, so a webhook and a browser callback cannot both grant.

## Frontend

- TanStack Query owns server state; keys are namespaced (`leads`, `lead`, `search`, `campaign`, `admin-*`).
- `ProtectedRoute` and `usePermission` control what is rendered, but authorization always happens on the server.
- Components in `components/ui.tsx` provide the design system; `components/charts.tsx` wraps Recharts.
