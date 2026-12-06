# Moonlight CRM — Development Changelog

All notable changes made during the audit/development programme. This file records what actually changed, not what is planned.

## 2026-12-06 — v0.1.0 release security hardening

### Changed

1. **Attachment authorization** — attachment link and download routes now verify the parent conversation is visible to the caller even when its mailbox is missing, closing the null-`mailboxId` IDOR.
2. **Mailbox network security** — short, integer and IPv4-mapped private-address literals are rejected, and password-based IMAP now requires STARTTLS instead of falling back to cleartext.
3. **Attachment storage** — content-addressed bytes are unlinked only after both inbound and outbound tables confirm no remaining reference, preventing cross-tenant deletion; quarantine releases require an operator scanner.
4. **Mail composer** — attachment uploads send the CSRF header; view-only mailbox users can no longer close or reopen conversations through the UI or API.
5. **Email rendering** — inbound HTML now carries a restrictive CSP and blocks SVG, media and remote resource loads in addition to scripts and remote images.
6. **Administration** — last-active-Super-Admin checks are repeated inside the update/delete transaction, share revocation requires write access to the record, mailbox routing teams and access expiries are validated, and mailbox-bound outbox rows no longer fall back to a different sender when their mailbox is disabled.
7. **Tenant scoping** — mailbox team access, folder, OAuth app and realtime-event models are included in the Prisma workspace boundary.

### Verified

- `bun run test` — 333 passed, 1 skipped, 0 failed (334 tests, 62 files); the skip is the PostgreSQL dump test without pg tooling.
- `bun run typecheck`, `bun run lint` (0 errors, 40 existing warnings) and `bun run build` — passed.

## 2026-12-05 — First-admin recovery

### Changed

1. **Recovery command** — `bootstrap:recover --email <owner>` operates only on the admin recorded in `InstanceBootstrap`. It clears that admin's MFA, revokes their sessions and API keys, requires setup again, and issues a fresh one-hour password-reset link. Re-running it rotates the link and invalidates the previous one.
2. **Single-active-admin guard** — recovery refuses when another active Super Admin exists, both before and inside the transaction. It never creates an account, so it cannot introduce a second active Super Admin. A suspended bound owner is reactivated in place.
3. **Audit trail** — successful and refused recovery attempts append `bootstrap.recovery_issued` and `bootstrap.recovery_refused` workspace audit entries. The reset token and URL are never written to the audit metadata. Completing the new MFA enrollment still emits `bootstrap.setup_completed`.
4. **Tests** — `bootstrapRecovery.test.ts` covers rotation, old-link invalidation, MFA/session reset, password reset, API gating, audit entries, the active-Super-Admin refusal, and reactivation without creating a user.

## 2026-12-05 — First Super Admin security setup

### Changed

1. **Owner binding** — `BOOTSTRAP_ADMIN_EMAIL` binds the first workspace to the real owner account. A different account cannot claim it even with the setup token.
2. **One-time setup** — the existing atomic `SETUP_TOKEN` flow now records the consumed token time and the bound admin user in `InstanceBootstrap`.
3. **Mandatory MFA** — the first Super Admin is flagged `bootstrapSetupRequired`; every CRM API route returns `BOOTSTRAP_SETUP_REQUIRED` until TOTP enrollment is verified. Completion is recorded server-side and turns on the workspace admin-MFA policy.
4. **No default credential** — no account or password is shipped; the operator supplies the owner email and a one-time setup token, and the owner chooses their own password at signup.
5. **Migration** — SQLite and PostgreSQL migrations add the bootstrap setup fields to `User` and `InstanceBootstrap`.
6. **Tests** — `bootstrapAdminSetup.test.ts` covers no default account, owner-email mismatch, token consumption, API gating, MFA release and the resulting admin-MFA policy; `bootstrap.test.ts` and `firstRun.test.ts` were updated for the new gate and production owner requirement.

## 2026-12-05 — First-workspace bootstrap policy

### Changed

1. **Verification default** — `REQUIRE_EMAIL_VERIFICATION=bootstrap` now permits unverified workspace creation only while the instance has no workspace. Later unverified signups are blocked until verification is available.
2. **Setup token** — optional `SETUP_TOKEN` gates every first-workspace creation, including for already-verified accounts; it is compared before the workspace is created and is not logged. Failed attempts are rate-limited and logged without the token.
3. **Unsafe opt-out** — `REQUIRE_EMAIL_VERIFICATION=false` remains the explicit way to allow open, unverified workspace creation.
4. **Atomic bootstrap** — a singleton `InstanceBootstrap` row serializes verified and unverified first-workspace requests. The workspace, default pipeline, creator link, and claim completion happen in one transaction; a stale claim cannot finalize, and a repeated request cannot move an existing member and strand a workspace.
5. **Production fail-closed** — a production instance with no workspace and no `SETUP_TOKEN` refuses to start unless `ALLOW_OPEN_BOOTSTRAP=true` is explicitly set. A fresh deployment can therefore not silently expose the first-signup Super Admin window.
6. **Recovery and readiness** — `bootstrap:status`, `bootstrap:reset-claim`, `bootstrap:repair`, and `bootstrap:provision` inspect claim state, clear a stuck empty-instance claim, link an owner to an orphaned workspace, or pre-create the first workspace for an existing account. Administrators can send a test email from Settings, and startup/Settings warnings cover weak setup tokens and production outbox-only delivery.
7. **Onboarding** — the page refreshes after a conflict, disables creation while another bootstrap is in progress, explains outbox-only verification, and requires the setup token for verified first-workspace creators.
8. **Observability** — bootstrap claim conflicts, token rejection, completion and failure are structured log events; deployment-wide metrics expose workspace count and bootstrap state. Unknown verification policy values and weak setup tokens no longer pass silently.
9. **Tests** — `bootstrap.test.ts` covers setup token enforcement and closing the bypass; `bootstrapVerified.test.ts` covers a verified first-workspace creator; `bootstrapConcurrency.test.ts` covers atomic claims plus verified and unverified requests; `bootstrapFinalization.test.ts` covers stale-claim fencing and duplicate-request rollback; `bootstrapRateLimit.test.ts` covers repeated token failures; `bootstrapProcesses.test.ts` covers two operating-system processes; `setupEmail.test.ts` covers the administrator test email; `firstRun.test.ts` covers warnings, strict policy parsing, and production fail-closed selection.

## 2026-12-05 — Increment 1f: signed external audit anchors

**Branch:** `freebuff/da907e523b5117cda96fc559`

### Changed

1. **Daily signed digest** — after `AUDIT_ANCHOR_HOUR_UTC` (default 02:00 UTC), a leased scheduler writes one HMAC-SHA256-signed file per UTC day to `AUDIT_ANCHOR_DIR`, containing every audit chain's `chainId`, `sequence` and `headHash`. Files use exclusive create and are never overwritten.
2. **Verification** — `bun run audit:verify-anchors [-- --json]` verifies each batch and entry signature, then checks each newest anchor against the current chain prefix. A later append is accepted; an edited or missing anchored entry, or a shortened chain, fails with a non-zero exit.
3. **Operations** — added `AUDIT_ANCHOR_DIR`, `AUDIT_ANCHOR_KEY`, `AUDIT_ANCHOR_HOUR_UTC` and `AUDIT_ANCHOR_SCHEDULER` configuration and documented append-only/offsite storage, key custody and the retention conflict.
4. **Tests** — `backend/tests/auditAnchors.test.ts` covers a clean anchor, later appends, an edited anchored entry and a rewritten anchor file.

### Verified

- `bun test` (SQLite) — 288 passed, 1 skipped, 0 failed (289 tests, 46 files).
- `bun run test:postgres` — 281 passed, 8 SQLite-only skips, 0 failed (289 tests, 46 files).
- `bun run typecheck` and `bun run lint` — passed.
- Clean signed stores are covered by `auditAnchors.test.ts`; the CLI exits 1 for malformed or empty anchor stores.

## 2026-12-05 — Increment 1e: idle session expiry

**Branch:** `freebuff/da907e523b5117cda96fc559`

### Changed

1. **Idle deadline** — `Session.lastActiveAt` is touched at most once a minute by authenticated requests. A request older than the configured idle window deletes that session and returns 401, without affecting the user's other sessions.
2. **Policy** — `SESSION_IDLE_MINUTES` (default 30, bounded 5–1440) and `SESSION_IDLE_WARNING_MINUTES` (default 2) are returned by `GET /api/me` as `sessionPolicy`.
3. **Browser warning** — a fixed app-shell notice counts down the final warning window, offers “Stay signed in” (which refreshes the session) and asks the server to validate at the deadline. An inactive tab therefore cannot sign out a session another tab is actively using.
4. **Migrations** — added `lastActiveAt` to both SQLite and PostgreSQL migrations; existing sessions receive the migration timestamp.

### Verified

- `bun test` (SQLite) — 285 passed, 1 skipped, 0 failed (286 tests, 45 files).
- `bun run test:postgres` — 278 passed, 8 SQLite-only skips, 0 failed (286 tests).
- New `backend/tests/sessionIdle.test.ts` covers the policy response, activity touch and per-session revocation.
- `bun run typecheck`, `bun run lint` (0 errors) and `bun run build` — passed.
- The browser warning was not exercised in a real browser in this environment.

## 2026-12-05 — Increment 1d: bounded audit-chain verification

**Branch:** `freebuff/da907e523b5117cda96fc559`

### Changed

1. **Bounded verification** — `verifyAuditChain` now reads hashed entries in keyset batches of 500 ordered by `sequence`, so a large workspace is never loaded into memory. Existing full-chain behaviour is unchanged.
2. **Resumable cap** — the service accepts `limit` and `afterSequence`; the route accepts `?limit=` (1–10,000) and `?after=`. A capped response returns `truncated: true` and `nextSequence`, which the caller passes back as `after` to continue.
3. **Tests** — added a service test that caps at two entries, resumes twice and completes the chain, plus an endpoint test asserting the cursor response.

### Verified

- `bun test` (SQLite) — 282 passed, 1 skipped, 0 failed (283 tests).
- `bun run test:postgres` — 275 passed, 8 SQLite-only skips, 0 failed (283 tests).
- `bun run typecheck`, `bun run lint` (0 errors) — passed.

## 2026-12-05 — Increment 1c: PostgreSQL verification and fixes

**Branch:** `freebuff/da907e523b5117cda96fc559`

### Changed

1. **PostgreSQL verification** — started an unprivileged PostgreSQL 16.2 server, applied all 15 PostgreSQL migrations (including `20261206150000_audit_hash_chain`), confirmed the `AuditChain` table, `sequence`/`prevHash`/`hash` columns and unique index, ran the smoke test and the full PostgreSQL backend suite.
2. **TOTP table mapping** — removed `@@map("twoFactor")` from `TwoFactor`. SQLite resolved the lowercase name case-insensitively; PostgreSQL did not, so `/api/auth/two-factor/enable` returned 500. The table created by both migration histories is `"TwoFactor"`.
3. **PostgreSQL backup URLs** — added `scripts/pg-url.ts` and used it in `backup-db.ts` and `restore-db.ts` so Prisma-only query parameters (`schema`, `connection_limit`, `pool_timeout`, `socket_timeout`, `pgbouncer`) are stripped before calling libpq, with non-public schemas passed as `--schema`.
4. **Reports** — audit, security, changelog and test reports updated with the PostgreSQL evidence.

### Verified

- `bun run test:postgres` — 273 passed, 8 SQLite-only skips, 0 failed (281 tests, 44 files, 1,144 expectations, 187.93s).
- `bun run db:smoke:postgres` — passed.
- `bun run test` (SQLite) — 280 passed, 1 skipped, 0 failed.
- `bun run typecheck`, `bun run lint` (0 errors) and `bun run build` — passed.

### Environment note

The initial PostgreSQL run exhausted the default 100-connection limit because 44 isolated test processes each open a pool; the server was restarted with `max_connections=400`. This is test-environment capacity, not an application defect. PostgreSQL client binaries were extracted unprivileged so the backup round-trip could run instead of being skipped.

### Migration note

No new migration was needed for the `TwoFactor` mapping change: both SQLite and PostgreSQL migrations already create `"TwoFactor"`. The fix aligns Prisma with the existing table.

## 2026-12-05 — Increment 1b: tamper-evident audit chain

**Branch:** `freebuff/da907e523b5117cda96fc559`

### Changed

1. **Schema and migrations** — added nullable `sequence`, `prevHash` and `hash` columns to `AuditLog`, a `@@unique([workspaceId, sequence])` index, and an `AuditChain` head table. Added matching SQLite and PostgreSQL migrations; the PostgreSQL schema copy was regenerated.
2. **Chain writer** — `backend/src/services/auditChain.ts` appends every entry inside a transaction, computes a SHA-256 hash over the entry plus the previous hash, and advances the head with an optimistic compare-and-swap. Conflicts retry, and appends are serialised per chain in-process to avoid SQLite transaction timeouts. `recordWrite.audit()` and mailbox retention both use it.
3. **Verification** — `GET /api/settings/audit/verify` recomputes the chain and reports edits, sequence gaps, missing heads, truncation and legacy (pre-chain) entries. It requires `audit.read` through the existing permission map.
4. **Tests** — `backend/tests/auditChain.test.ts` covers concurrent linkage, tamper detection, truncation detection and the authenticated endpoint.
5. **Docs** — audit, security, remaining-work, test and deployment reports updated; README documents the chain and its limits.

### Verified

- `bun run typecheck` — exit 0.
- `bun run lint` — 0 errors, 39 pre-existing warnings.
- `bun test --isolate --timeout 30000 backend/tests` — 280 passed, 1 skipped, 0 failed (281 tests, 44 files, 1,221 expectations).
- `bun run build` — exit 0.

### Failure found and corrected during verification

Five concurrent audit appends exhausted SQLite’s interactive-transaction timeout. Appends are now queued per chain in-process while the database compare-and-swap still protects cross-process writers.

### Not changed

- Legacy audit rows keep null hashes and are reported as legacy; they are not backfilled.
- No external anchor, WORM copy or SIEM export yet (SEC-05b).
- No UI changes, deployment, commit or push at the time of writing.

## 2026-12-05 — Increment 1a: authorisation coverage, UK-first defaults, audit evidence

**Branch:** `freebuff/da907e523b5117cda96fc559`  
**Status:** uncommitted working-tree changes at the time of writing.

### Changed

1. **Central route permission coverage** — `backend/src/lib/permissions.ts`
   - `GET|HEAD|OPTIONS /api/events` now requires `records.read`.
   - `GET /api/attachments…` now requires `mailboxes.read`; mutating attachment requests require `mailboxes.reply`.
   - `/attachment-quarantine` deliberately remains outside the central map because the router enforces per-mailbox manage access (or Super Admin). A workspace-wide `mailboxes.manage` check would break delegated mailbox managers.
   - Added a comment documenting that quarantine review is self-enforcing.

2. **UK-first defaults for new workspaces** — `backend/src/routes/workspaces.ts`
   - Added `NEW_WORKSPACE_DEFAULTS`: `GBP`, `Europe/London`, `currencyDecimals: 2`, `dateFormat: "dd/MM/yyyy"`, `timeFormat: "24h"`, `weekStartsOn: 1`, `fiscalYearStartMonth: 4`.
   - Defaults are written explicitly on workspace creation. Database defaults and existing workspace rows are unchanged, so no upgrade rewrites a customer’s settings.
   - Pipeline creation and Super Admin assignment are unchanged.

3. **Regression tests**
   - `backend/tests/routePermissions.test.ts` — 45 method/path cases covering records, reports, imports, settings, API keys, backups, mail, notification events and deliberate session-only routes.
   - `backend/tests/localisation.test.ts` — verifies new workspaces receive UK defaults and the seeded US workspace keeps USD/Los Angeles/0 decimals.

4. **Documentation**
   - Added the seven `docs/MOONLIGHT_*.md` reports.
   - README now states the UK-first creation defaults and that existing workspaces are never rewritten.

### Verified

- `bun run typecheck` — exit 0.
- `bun run lint` — 0 errors, 39 pre-existing warnings.
- `bun test --isolate --timeout 30000 backend/tests` — 276 passed, 1 skipped, 0 failed.
- `bun run build` — exit 0.

### Failure found and corrected during verification

The first full-suite run failed `quarantineReview.test.ts`: adding a central `mailboxes.manage` requirement to quarantine routes turned an expected `404` into `403` for an unassigned member and would have blocked delegated mailbox managers. The mapping was removed; the router’s mailbox-level check remains the authority. The focused test and the full suite then passed.

### Not changed

- No Prisma schema or migration changes.
- No dependency changes.
- No authentication, session, MFA or API-key behaviour changes.
- No deployment, commit or push.
- Existing workspace settings and data are untouched.

### Known limitations of this increment

- Email verification, idle session expiry, CSRF tokens, shared rate limits, tamper-evident audit, per-key network controls, quotes/invoices, portal, workflow automation and AI remain open.
- The UI was not exercised in a browser in this increment.

## Security tranche: verification, sessions, CSRF and shared limits

- **Email verification:** Better Auth one-hour links are sent through SMTP (`SMTP_URL`) or captured in `EMAIL_OUTBOX_DIR`. Workspace creation and invite acceptance return `EMAIL_VERIFICATION_REQUIRED` until the address is verified. Existing accounts are grandfathered by a data migration; unverified users can still sign in and resend the link. The signup flow routes to onboarding, which explains the block and offers resend.
- **Session hardening:** `SESSION_MAX_ACTIVE` (default 10) revokes the oldest sessions before creating a new one. The session list includes `lastActiveAt`; IP addresses and user agents remain unpersisted.
- **CSRF:** cookie-authenticated non-GET API requests require `X-Moonlight-CSRF: 1`; bearer API keys are exempt. The browser client and test helper send it.
- **Shared rate limits:** fixed-window counters moved from process memory to the `RateLimitBucket` table so replicas share limits. Expired buckets are cleaned opportunistically.
- **Tenant tests:** cross-workspace reads, writes and deletes now cover contacts, companies, tasks, tickets, saved views, custom fields, settings users and search.
- **Docs:** deployment and test-report guidance now covers `SMTP_URL`, `SMTP_FROM`, `EMAIL_OUTBOX_DIR` and `SESSION_MAX_ACTIVE`.

Verification: SQLite 292 passed / 1 skipped / 0 failed; PostgreSQL 285 passed / 8 skipped / 0 failed; typecheck, lint, schema validation and production build pass. Browser verification and onboarding were compiled but not viewed in a real browser.

## Commercial money foundation

- Added `Quote`/`QuoteLine` and `Invoice`/`InvoiceLine` tables. Amounts are integer minor units with an explicit currency and decimal snapshot; quantities are thousandths and tax/discount rates are basis points.
- Added integer-only half-away-from-zero calculations in `backend/src/lib/money.ts`, plus persistence helpers that store calculated line snapshots in one transaction.
- Added the commercial tables to tenant scoping and migration coverage, with property-based rounding tests and SQLite/PostgreSQL persistence tests.

Existing `Deal.amount` values remain in major units and are not migrated.

## Commercial document API

- Added authenticated, workspace-scoped CRUD routes for quotes and invoices. Creation calls the commercial document helpers; updates replace line snapshots and recalculate totals in integer minor units.
- Quote and invoice updates remain tenant-safe: foreign deal/quote links are rejected, currency changes require replacement lines, and invoice payments cannot exceed the total.
- Added OpenAPI paths and schemas, record permissions, audit events, and a two-workspace API test covering reads, writes, updates, deletes, cross-tenant rejection and overpayment rejection.

Verification: SQLite 302 passed / 1 skipped / 0 failed; PostgreSQL focused route test 1 passed / 0 failed; typecheck, lint, schema validation and production build pass.

## First-run onboarding

> Superseded by the first-workspace bootstrap policy above.

- Email verification is now required only when the instance has a configured sender (`SMTP_URL` or `EMAIL_OUTBOX_DIR`), with `REQUIRE_EMAIL_VERIFICATION` override. A fresh install can create its first workspace immediately.
- Signup does not attempt to send a verification email when verification is disabled, and onboarding reports that delivery is not configured instead of claiming a link was sent.
- Startup logs a warning, and the settings API exposes an admin-only setup warning, while verification is auto-disabled because no SMTP or outbox sender is configured.
- Added tests for the no-sender first-run path and the explicitly required verification path.

## Commercial credit notes

- Negative quantities and unit prices now produce credit lines with the same integer-only, half-away-from-zero rounding rules.
- Added `CreditNote`/`CreditNoteLine` tables. Credit-note totals are stored as negative minor-unit integers in the invoice's currency snapshot, and line snapshots are stored transactionally.
- Added invoice reconciliation over gross total, non-void credits and payments. Credit creation rejects positive totals, currency mismatches, over-crediting and foreign invoices; invoice payments cannot exceed the post-credit balance.
- Added negative-line rounding property tests, credit-note persistence and reconciliation tests, cross-workspace credit-note scoping, and migration coverage.

Verification: SQLite 305 passed / 1 skipped / 0 failed; PostgreSQL focused money and credit-note tests 12 passed / 0 failed; typecheck, lint, schema validation and production build pass. Credit notes currently have no HTTP or browser UI.
