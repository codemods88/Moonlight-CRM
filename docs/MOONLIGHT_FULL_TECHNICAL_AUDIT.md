# Moonlight CRM — Full Technical Audit

**Audit date:** 5 December 2026  
**Branch:** `freebuff/da907e523b5117cda96fc559`  
**Method:** direct source inspection, schema inspection, route inventory, and execution of the automated checks recorded in `MOONLIGHT_TEST_REPORT.md`. No production deployment or destructive migration was performed.

## 1. Executive summary

Moonlight CRM is a mature multi-tenant CRM, not a prototype. The repository contains a complete authentication and workspace layer, a tenant-scoped data access layer, email/mailbox infrastructure, reporting, imports, backups and an existing security programme. The main gaps are commercial depth (quotes, invoices, portal, workflow automation), durable cross-replica job execution, and third-party assurance evidence.

This pass found **29 tracked issues**: **0 P0**, **15 P1**, **12 P2**, **2 P3**. Fifteen are fixed: the authorisation map, the audit hash chain and external anchors, UK-first creation defaults, test/audit evidence gaps, two PostgreSQL-only production bugs, idle and concurrent session controls, CSRF headers, shared rate limiting, email verification, tenant-boundary regression coverage, and the integer-minor-unit document money model. The remaining 14 are listed with status and recommended remediation.

No confirmed authentication bypass or cross-tenant read was found in this pass. That is not a guarantee: the application has not had an independent penetration test, and several P1 risks below remain open.

## 2. Architecture as implemented

| Layer | Implementation | Evidence |
| --- | --- | --- |
| Frontend | React 19 + Vite 7 + React Router 7, lazy-loaded pages, shared UI primitives | `frontend/src/App.tsx`, `frontend/src/components/ui.tsx` |
| Backend | Bun + Hono 4, 31 route modules mounted under `/api` | `backend/src/server.ts`, `backend/src/routes/index.ts` |
| Database | Prisma 6 with SQLite (development/default) and a mirrored PostgreSQL schema/migration history | `backend/prisma/schema.prisma`, `backend/prisma/postgresql/` |
| Multi-tenancy | `workspaceId` on tenant tables; Prisma client extension injects and constrains it through `AsyncLocalStorage` | `backend/src/lib/prisma.ts` |
| Auth | Better Auth cookie sessions, 12-character minimum password, admin-issued reset links, TOTP MFA, backup codes, session listing/revocation | `backend/src/lib/auth.ts`, `backend/src/lib/authHandler.ts`, `backend/src/routes/account.ts` |
| Authorisation | Role defaults + explicit per-user permissions, record scope (`workspace`/`team`/`own`), team scoping, record shares, mailbox access levels | `backend/src/lib/permissions.ts`, `backend/src/lib/mailboxAccess.ts`, `backend/src/routes/recordShares.ts` |
| API access | Hashed bearer keys with prefixes, scopes, expiry, rotation, revocation, last-used timestamps, service accounts | `backend/src/lib/apiKeys.ts`, `backend/src/routes/apiKeys.ts` |
| Email | IMAP/SMTP + Google/Microsoft OAuth, sync, IDLE, drafts, attachments, quarantine, suppression, retention, legal hold, outbox, export | `backend/src/services/mailbox*`, `backend/src/routes/mailboxes.ts`, `backend/src/routes/outbox.ts` |
| Jobs | In-process schedulers with database leases for outbox/backup work; sequence scheduler has no distributed lease | `backend/src/services/*Scheduler.ts`, `README.md` |
| Realtime | Authenticated SSE with a short-lived `RealtimeEvent` table for cross-replica fan-out | `backend/src/routes/events.ts`, `backend/src/lib/events.ts` |
| Files | Attachment bytes in DB or `MAILBOX_ATTACHMENT_DIR`; signed downloads; policy/magic-byte checks; pluggable scanner | `backend/src/services/attachmentStore.ts`, `backend/src/routes/attachments.ts` |
| Observability | Structured JSON logs, request IDs, redaction, `/api/health`, `/api/metrics`, optional alert webhook | `backend/src/lib/logger.ts`, `backend/src/services/observability.ts` |
| Hosting | Docker (SQLite and PostgreSQL variants), Compose, CI for both databases, E2E and images | `Dockerfile`, `docker-compose*.yml`, `.github/workflows/ci.yml` |
| Tests | 46 backend test files (289 tests), 6 Playwright specs | `backend/tests/`, `e2e/` |

### Data model

56 Prisma models, including workspace, users/sessions/accounts/MFA, teams, contacts/companies/deals/pipelines, tickets, tasks, activities/comments, conversations/messages, sequences, templates, saved views, imports, notifications, audit logs, custom fields, mailboxes/access/folders/OAuth apps, attachments, outbox, suppressions, API keys/service accounts, record shares, job leases, backup policy/runs and realtime events.

Every business table carries `workspaceId` (some nullable for legacy rows). The Prisma extension is the primary tenant boundary; raw SQL must add the workspace predicate manually. A schema-sync test keeps the SQLite and PostgreSQL copies aligned.

## 3. Module status

| Module | Status | Notes |
| --- | --- | --- |
| Contacts, companies, deals, pipelines | Working | CRUD, bulk actions, stages, tags, custom fields, lead score, trash/restore |
| Tickets and tasks | Working | Assignment, status, SLA fields, comments, notifications |
| Inbox and shared mailboxes | Working, advanced | IMAP/SMTP/OAuth, sync, drafts, attachments, routing, quarantine, retention, export |
| Sequences and templates | Working | Five-minute in-process scheduler; documented single-replica limitation |
| Reports | Working, partial | Revenue, pipeline, win rate, ticket metrics, CSV exports; no AR ageing/retention/commission reporting |
| Imports | Working | Validation, row errors, create/update, history |
| Search | Working | SQLite FTS5 / PostgreSQL GIN, workspace-filtered |
| API and API keys | Working | OpenAPI served, scoped keys, service accounts |
| Backups | Working | Verified SQLite/PostgreSQL backups, encryption, offsite copy, in-app policy |
| Quotes, invoices, products | **Partial** | Integer minor-unit models, workspace CRUD routes and credit notes; no products, revisions, approvals, partial payments, PDFs or UI |
| Customer portal | **Missing** | No customer identity or portal routes |
| Workflow automation | **Missing** | Sequences are a narrower, separate engine |
| AI assistant | **Missing** | No provider abstraction |
| Calendar sync / SMS / WhatsApp / telephony | **Missing** | Email is the only live channel |

## 4. Issue register

Severity: P0 critical, P1 commercial/security blocker, P2 material improvement, P3 optional.

### 4.1 Fixed in this increment

| ID | Severity | File | Issue | Fix | Tests |
| --- | --- | --- | --- | --- | --- |
| AUTH-01 | P1 | `backend/src/lib/permissions.ts` | The central route map did not classify `/events` or `/attachments`, so those routes relied only on route-local checks. | `/events` now requires `records.read`; `/attachments` requires `mailboxes.read` or `mailboxes.reply`. Quarantine review remains self-enforcing because it is scoped per mailbox. | `backend/tests/routePermissions.test.ts` (45 cases) |
| SEC-05a | P1 | `AuditLog` model, `backend/src/services/auditChain.ts` | Audit entries were ordinary mutable rows with no linkage, so edits and deletions were undetectable. | Added `sequence`/`prevHash`/`hash`, a per-workspace chain head, an optimistic append with retries, and `GET /api/settings/audit/verify`. Legacy rows without hashes are reported separately. Daily external anchoring is implemented as SEC-05b; SIEM streaming remains open. | `backend/tests/auditChain.test.ts` |
| SEC-05b | P1 | `backend/src/services/auditAnchors.ts`, `scripts/verify-audit-anchors.ts` | The audit chain lived only in the same database as the rows it protected, so a DB administrator could rewrite both. | Added a daily HMAC-signed digest of every chain head, written with exclusive-create semantics to `AUDIT_ANCHOR_DIR` for append-only or offsite storage, plus `bun run audit:verify-anchors` to verify signatures and each anchored chain prefix. | `backend/tests/auditAnchors.test.ts` |
| SEC-02a | P1 | `Session` model, `backend/src/lib/http.ts`, `frontend/src/components/chrome/IdleSessionWarning.tsx` | Sessions had no inactivity expiry, so an unused stolen cookie stayed valid for up to 30 days. | Added per-session `lastActiveAt`, a 30-minute configurable idle deadline enforced on every authenticated request, per-session revocation at the deadline, and a browser warning with a keep-alive action. | `backend/tests/sessionIdle.test.ts` |
| SEC-01 | P1 | `backend/src/lib/auth.ts`, `backend/src/services/systemEmail.ts` | `requireEmailVerification: false` and no verification sender. | Added one-hour Better Auth verification links via `SMTP_URL` or `EMAIL_OUTBOX_DIR`; workspace creation and invite acceptance require `emailVerified`; existing accounts were grandfathered by migration. | `backend/tests/emailVerification.test.ts` |
| SEC-02b | P1 | `backend/src/lib/auth.ts`, `backend/src/routes/account.ts` | No concurrent-session cap or last-used detail. | Added `SESSION_MAX_ACTIVE` (default 10) with oldest-session revocation before creation, and `lastActiveAt` in the session list without storing IP/user agent. | `backend/tests/securityHardening.test.ts` |
| SEC-03 | P1 | `backend/src/server.ts` | Cookie mutations relied only on origin checks. | Added a required `X-Moonlight-CSRF: 1` header for cookie-authenticated non-GET API requests; bearer API keys are exempt. | `backend/tests/securityHardening.test.ts` |
| SEC-04 | P1 | `backend/src/lib/rateLimit.ts` | Limits were process-local. | Moved fixed windows to the shared `RateLimitBucket` table with compare-and-set resets and opportunistic cleanup. | `backend/tests/securityHardening.test.ts` |
| DATA-01 | P1 | `backend/prisma/schema.prisma`, `backend/src/lib/money.ts` | No quote/invoice money model; new documents could inherit floating-point rounding. | Added quote/invoice tables storing integer minor units, explicit currency snapshots and per-line tax/discount basis points. Integer-only half-away-from-zero calculations are property-tested. | `backend/tests/money.test.ts`, `backend/tests/commercialDocuments.test.ts` |
| PG-01 | P1 | `backend/prisma/schema.prisma` | `TwoFactor` was mapped to lowercase `twoFactor`; SQLite is case-insensitive but PostgreSQL is not, so TOTP enrolment returned “table public.twoFactor does not exist”. | Removed the `@@map`, which matches the `"TwoFactor"` table created by both migration histories. | `accessControl.test.ts` on PostgreSQL |
| PG-02 | P1 | `scripts/backup-db.ts`, `scripts/restore-db.ts` | The Prisma `DATABASE_URL` was passed unchanged to `pg_dump`/`pg_restore`; libpq rejects Prisma-only parameters such as `schema` and `connection_limit`, so in-app PostgreSQL backups failed. | Added `scripts/pg-url.ts` to strip Prisma-only parameters and apply a non-public schema with `--schema`. | `backups.test.ts`, `backup.test.ts` on PostgreSQL |
| LOC-01 | P2 | `backend/src/routes/workspaces.ts` | New workspaces inherited US defaults (USD, Los Angeles, 0 decimals, Sunday weeks). | `NEW_WORKSPACE_DEFAULTS` writes GBP, Europe/London, 2 decimals, `dd/MM/yyyy`, 24h, Monday weeks and April fiscal start at creation only. Existing workspaces are untouched. | `backend/tests/localisation.test.ts` |
| OPS-01 | P2 | `docs/` | None of the required audit/report documents existed. | Added the seven documents in this directory. | Documentation review |
| TEST-01 | P2 | `backend/tests/routePermissions.test.ts` | No regression coverage locked the route-to-permission map. | Added a 45-case table covering records, reports, imports, settings, API keys, backups, mail and deliberate session-only routes. | Same file |
| TEST-02 | P2 | `backend/tests/localisation.test.ts` | No test protected existing workspaces from default changes. | Added creation-default and existing-workspace assertions. | Same file |

### 4.2 Open issues

| ID | Severity | File / area | What is wrong | Why it matters | Recommended solution |
| --- | --- | --- | --- | --- | --- |
| SEC-06 | P1 | `backend/src/lib/apiKeys.ts` | Keys have scopes and expiry but no network allowlist, per-key quota or rotation overlap. | A leaked key works from anywhere until revoked; rotation breaks live integrations instantly. | Add CIDR allowlists, per-key quotas, last-used IP, expiry warnings, and a dual-key grace window. |
| FEAT-01 | P1 | Product/commercial modules | No products, quotes, invoices, payments or credit notes. | Blocks the commercial CRM use case in the brief. | Add product, quote, invoice, payment and credit-note models with numbering, tax, PDFs, revisions and acceptance. |
| FEAT-02 | P1 | Customer portal | No customer identity, authentication or scoped portal routes. | Customers cannot self-serve quotes, invoices, documents or tickets. | Add a separate `PortalAccount` identity, invite flow, scoped queries and portal UI. |
| FEAT-03 | P1 | Workflow automation | No workflow definitions, triggers, conditions, durable runs or execution history. | Automation is a core paid CRM capability and the current scheduler is single-replica. | Add workflow/version/run/step tables, a DB-leased worker, retries and idempotency. |
| SEC-07 | P2 | Sequence scheduler | No distributed lease; README requires one designated replica. | Two replicas can advance the same sequence twice. | Move sequence advancement onto a leased job queue. |
| SEC-08 | P2 | `backend/src/lib/permissions.ts` | Permissions are record- and module-level; no field-level access. | Sensitive fields (deal value, contact PII) are visible to anyone with record read. | Add field-level read/write policy and redaction at the serialization boundary. |
| SEC-09 | P2 | Attachment policy | Built-in extension/magic-byte checks plus an optional external scanner; no bundled AV. | Malware can pass if no scanner is configured. | Bundle a ClamAV sidecar or require a scanner in production and fail closed. |
| SEC-10 | P2 | Auth | No SSO/SAML/OIDC or SCIM. | Enterprise buyers require central identity and deprovisioning. | Add OIDC/SAML SSO and SCIM with per-workspace configuration. |
| DATA-02 | P2 | `backend/prisma/schema.prisma` and `postgresql/schema.prisma` | Two schema copies must be kept in sync. | Drift can break one database provider. | Keep the sync check in CI; consider a single provider-agnostic schema when Prisma supports it. |
| FEAT-04 | P2 | AI | No AI assistant architecture. | The brief asks for optional, permission-safe AI. | Add a provider interface, encrypted config, scoped retrieval, confirmation gates and a no-AI fallback. |
| FEAT-05 | P2 | Calendar | No calendar sync or meeting scheduling. | Limits email-centric sales workflows. | Add ICS and Google/Microsoft calendar OAuth adapters. |
| UI-01 | P2 | Frontend | This pass did not click through the UI in a browser. | Typecheck/build do not prove interaction quality. | Run the Playwright suite and a manual pass for new/changed screens. |
| FEAT-06 | P3 | Communications | No SMS, WhatsApp or telephony adapters. | Omnichannel is optional at this stage. | Add provider adapters with explicit credential-required states; never simulate delivery. |
| OPS-02 | P3 | Trust | No trust page, status page, DPA/subprocessor list or pen-test summary. | Slows enterprise sales. | Publish trust artifacts and commission an independent test. |

## 5. Architectural weaknesses

1. **Money representation** is the main blocking design issue for quotes and invoices. New modules must use minor units; retrofitting `Deal.amount` is a separate, risky migration.
2. **Job execution** is split between in-process timers and DB leases. A general leased job runner is needed before workflow automation.
3. **Audit integrity** now detects edits and truncation inside the database, but an attacker who can rewrite both the rows and the chain head can forge it; external anchoring is still missing.
4. **Rate limiting** is not shared across replicas.
5. **Provider-specific schema mirroring** adds maintenance overhead but is currently guarded by a drift test.
6. **UI assurance** depends on Playwright and manual review; the backend suite is much stronger than the frontend suite.

## 6. Verification performed

- `bun run typecheck` — passed (frontend + backend).
- `bun run lint` — 0 errors, 39 pre-existing warnings.
- `bun test --isolate --timeout 30000 backend/tests` — 288 passed, 1 skipped, 0 failed (289 tests, 46 files, 1,258 expectations).
- `bun run db:deploy:postgres` — all 15 migrations applied to PostgreSQL 16.2, including the audit-chain migration; `AuditChain`, the three columns and the unique sequence index were confirmed.
- `bun run test:postgres` — 281 passed, 8 SQLite-only skips, 0 failed (289 tests, 46 files, 1,181 expectations).
- `bun run db:smoke:postgres` — placed in the sandbox and passed (tables, tenant writes, full-text search).
- `bun run build` — passed.

Playwright E2E, Docker smoke tests and an external penetration test were **not** run. See `MOONLIGHT_TEST_REPORT.md`.
