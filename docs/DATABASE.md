# Database

Prisma over SQLite in development and PostgreSQL in production. All application
code goes through Prisma; there are no raw SQL writes outside migrations.

## Schema map

Canonical file: `packages/core/prisma/schema.prisma`.

| Group | Models | Notes |
| --- | --- | --- |
| Identity | `User`, `Session`, `VerificationToken`, `Organization`, `Membership`, `Invitation` | Opaque session tokens stored as SHA-256 hashes; single-use verification/reset tokens |
| Billing | `Plan`, `Subscription`, `Payment`, `CreditAccount`, `CreditTransaction` | Every ledger row has `balanceAfter`; `idempotencyKey` is unique |
| Discovery | `Search`, `SearchResult`, `Business`, `BusinessSource` | `Business` is shared across workspaces; visibility is granted by `SearchResult` or `SavedLead` |
| Intelligence | `WebsiteAnalysis`, `BusinessSignal`, `LeadScore` | Append-only history for analyses and scores |
| Enrichment | `Contact` | `orgId` is null for provider-sourced rows and set for manually added ones |
| CRM | `Pipeline`, `PipelineStage`, `SavedLead`, `LeadActivity`, `Task`, `Tag` | `SavedLead` is unique per `(orgId, businessId)` |
| AI | `Conversation`, `ConversationMessage`, `AgentRun`, `ToolExecution` | Token usage and latency recorded per run |
| Outreach | `Campaign`, `CampaignRecipient`, `CampaignMessage`, `EmailEvent`, `CommunicationPreference`, `SuppressionRecord` | Delivery state only changes from provider webhooks or a confirmed send |
| Platform | `Integration`, `WebhookEvent`, `AuditLog`, `Notification`, `FeatureFlag`, `Job`, `ImportJob` | `WebhookEvent.eventId` is unique for webhook idempotency |

### Portability rules

- No database enums: status columns are `String` with documented values.
- No arrays or `jsonb`: structured payloads are `TEXT` written with `json()` and
  read with `parseJson()` from `packages/core/src/db.ts`.
- Money is stored in integer paise.
- Timestamps are `DateTime` in UTC.

Changing the engine is therefore a datasource change, and nothing else.

## Local development (SQLite)

```bash
npm install
npm run setup          # prisma generate + db push + seed
```

The database file is `packages/core/prisma/dev.db` (gitignored, matched by `*.db`).

## Production (PostgreSQL)

Prisma allows one literal `provider` per schema file, so the PostgreSQL schema is
generated from the canonical one instead of being maintained by hand:

```bash
npm run db:prepare:postgres   # writes packages/core/prisma/schema.postgres.prisma
npm run db:validate:pg        # validates it without a live server
```

Shipping to PostgreSQL:

```bash
export DATABASE_URL='postgresql://user:pass@host:5432/mantis?schema=public&sslmode=require'
npm run db:generate:pg        # generates the client from the PostgreSQL schema
npm run db:deploy:pg          # prisma migrate deploy (applies migrations/)
npm run db:seed               # plans + feature flags
```

`prisma migrate deploy` applies
`packages/core/prisma/migrations/20261128000000_init_postgres/migration.sql`,
which was generated with `prisma migrate diff --from-empty` and contains the full
initial DDL (tables, indexes, unique constraints, foreign keys).

**Status: executed and verified** on PostgreSQL 16.4 on 28 November 2026.
`migrate deploy` applied `20261128000000_init_postgres` to a real staging server
and produced 43 tables and 102 indexes; `npm run db:seed` wrote the four plans
(`free`, `starter`, `growth`, `business`) and the feature flags. The recorded
state is readable with `npm run db:status:pg`.

What was verified on that server, not just generated:

| Check | Result |
| --- | --- |
| `prisma migrate deploy` | migration applied, `_prisma_migrations.finished_at` set |
| `prisma db seed` | 4 plans + feature flags |
| API integration suite (`TEST_DATABASE_URL=… npx vitest run apps/api/test`) | 18/18, with the database reset by replaying the migration files |
| `node scripts/verify-api.mjs` | 13/13 against the PostgreSQL-backed API |
| `node scripts/verify-flows.mjs` | 41/41 (import/export, campaigns, invitations, verification, reset, credits) |
| Worker job lifecycle | real `SEARCH_RUN` and `CAMPAIGN_SEND_BATCH` jobs claimed, executed and completed |

### Running the suite against PostgreSQL

The suite uses SQLite by default. Point it at a disposable PostgreSQL database to
replay the migrations and run every test there:

```bash
createdb mantis_test   # or provision a throwaway database
TEST_DATABASE_URL='postgresql://user:pass@host:5432/mantis_test?schema=public' npx vitest run apps/api/test
```

`apps/api/test/global-setup.ts` resets PostgreSQL with `prisma migrate reset`, so
the migration files themselves are exercised on every run. Never point
`TEST_DATABASE_URL` at a database you want to keep.

### Timestamps and hand-written SQL

Prisma stores `DateTime` as `timestamp(3)` **without** time zone and always writes
UTC. If you change rows by hand, `now()` (a `timestamptz`) is converted to the
session time zone on the way in, which silently shifts a value by your UTC offset
— a scheduled campaign written that way will not come due. Use one of:

```sql
SET TIME ZONE 'UTC';   -- simplest: make the session UTC
-- or
UPDATE "Campaign" SET "scheduledAt" = (now() AT TIME ZONE 'UTC') - interval '1 minute';
```

### Behaviour differences worth knowing

| Behaviour | SQLite | PostgreSQL |
| --- | --- | --- |
| `contains` filters | case-insensitive for ASCII | case-sensitive; add `mode: 'insensitive'` if needed (see below) |
| Concurrency | one writer | real concurrent writers; credit debits run at `SERIALIZABLE` |
| DDL | `db push` | `migrate deploy` |

## Backup and restore

PostgreSQL:

```bash
# nightly logical backup
pg_dump --format=custom --file="mantis-$(date +%F).dump" "$DATABASE_URL"

# restore into an empty database
pg_restore --clean --if-exists --dbname="$DATABASE_URL" mantis-2026-11-28.dump
```

Rules:

- Take a platform snapshot before every migration and keep `pg_dump` output off
  the database host.
- Never edit `CreditTransaction` rows. Corrections are new `ADJUSTMENT` rows via
  `POST /api/admin/credits`, which preserves the audit trail.
- `uploads/` (campaign outbox, imports) is not in the database; back it up
  separately or move it to object storage.
- Restoring an older snapshot invalidates sessions created after it. That is
  safe: sessions are hashed tokens and users simply sign in again.

## Point-in-time recovery check

1. Restore the snapshot into a scratch database.
2. Point a staging API at it (`DATABASE_URL`) and start the worker.
3. Run `node scripts/verify-api.mjs` with a staging account.
4. Compare `CreditAccount.balance` against the sum of `CreditTransaction.amount`
   per workspace:

```sql
SELECT a."orgId", a.balance, COALESCE(SUM(t.amount), 0) AS ledger_sum
FROM "CreditAccount" a
LEFT JOIN "CreditTransaction" t ON t."orgId" = a."orgId"
GROUP BY a."orgId", a.balance
HAVING a.balance <> COALESCE(SUM(t.amount), 0);
```

No rows should be returned.

## Indexes that matter

| Query | Index |
| --- | --- |
| Lead list by workspace and stage | `SavedLead(orgId, stageId)` |
| Credit history | `CreditTransaction(orgId, createdAt)` |
| Search history | `Search(orgId, createdAt)` |
| Job claiming | `Job(status, runAt)` |
| Business dedupe | `Business(source, sourceId)`, `Business(phone)`, `Business(website)` |
| Campaign recipients | `CampaignRecipient(campaignId, status)` |
| Audit log | `AuditLog(orgId, createdAt)`, `AuditLog(action)` |

## Maintenance

- `Job` rows are re-queued by the worker when their lease exceeds ten minutes.
- `AuditLog`, `Notification` and `EmailEvent` grow without pruning; add a
  retention job before they become large (see `docs/PRODUCTION_READINESS.md`).
