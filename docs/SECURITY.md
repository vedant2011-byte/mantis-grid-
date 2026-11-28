# Security

## Authentication

- Passwords are hashed with scrypt (`N=16384, r=8, p=1`) and a per-user random salt; comparison is constant-time.
- Sessions are opaque 32-byte random tokens. Only the SHA-256 hash is stored, so a database leak does not yield usable cookies.
- The cookie is `httpOnly`, `SameSite=Lax`, `Secure` when `COOKIE_SECURE`/production, and expires after 7 days.
- Password reset and email verification tokens are single-use, stored hashed, and expire (24h for reset).
- Login and password-reset endpoints are rate limited; forgotten-password responses are identical whether or not the account exists.
- Changing a password deletes all of that user's sessions. Admin suspension does the same.

## Authorization

- Every org-scoped handler resolves membership server-side (`requireOrg`). An `X-Org-Id` header selects a workspace but never grants access; a non-member gets 403.
- Roles: `VIEWER` reads, `MEMBER` writes leads/searches/campaigns, `ADMIN` manages the team and workspace settings, `OWNER` bills and changes roles.
- Platform administration requires `user.isAdmin`, checked per request by `getAdmin`.
- Leads, businesses, contacts, searches, campaigns and credits are always filtered by `orgId`. A business is only visible if a search result or saved lead links it to the workspace.

## Request integrity

- `assertSameOrigin` rejects state-changing requests whose `Origin` does not match `APP_URL`/`WEB_ORIGIN`.
- JSON bodies are size limited (1 MiB, 12 MiB for imports).
- All input is validated with Zod schemas before reaching services.
- Webhooks verify signatures: Razorpay HMAC-SHA256 over the raw body, Resend via Svix signature over the raw body. The raw body is preserved specifically for this.
- Payments grant credits only after signature verification and are idempotent by payment id.
- Every credit movement has an idempotency key, so retried jobs and duplicate webhooks cannot double-charge or double-grant.

## Uploads and imports

- Imported files are parsed in memory; only rows are persisted. The import job records counts and per-row errors.
- Only `.csv`, `.xlsx` and `.xls` are accepted, with a 12 MiB body cap and a row cap.
- CSV cells that begin with `=`, `+`, `-` or `@` are neutralised on export to prevent spreadsheet formula injection.

## Outbound email

- Suppression records are checked before every send; bounces and complaints are added automatically from provider webhooks.
- Unsubscribe links are signed with an HMAC over workspace and address.
- Without a provider key nothing is sent; messages are written to the local outbox and marked `NOT_CONFIGURED` rather than `SENT`.

## Response headers

Every API response — including errors — carries `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and
`Permissions-Policy: camera=(), microphone=(), geolocation=()`. Production adds
`Strict-Transport-Security`. They are set once in `apps/api/src/app.ts` (`onSend`)
and asserted by `npm run verify:security`.

## Secrets

- Secrets live only in `.env` (gitignored) or the platform's secret store; the browser bundle contains none.
- `DEV_EXPOSE_TOKENS` echoes verification/reset tokens in API responses for local development. The API refuses to start with it enabled in production.
- Simulated billing is refused when `NODE_ENV=production`.

## Audit

`AuditLog` records lead changes, searches, campaigns, exports, role changes, invitations, admin actions and credit adjustments, with user, workspace, IP and metadata. It is append-only from the application's perspective.
