# Moonlight CRM — Test Report

**Date:** 5 December 2026  
**Runtime:** Bun 1.4.5, Linux, cloud workspace  
**Databases:** temp SQLite per test process; PostgreSQL 16.2 (unprivileged local server, port 55432) with a throwaway database per test process.

## 1. Summary

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (frontend + backend) | `bun run typecheck` | **Pass** (exit 0) |
| Lint | `bun run lint` | **Pass** — 0 errors, 39 warnings, 146 files |
| SQLite backend suite | `bun test --isolate --timeout 30000 backend/tests` | **292 passed, 1 skipped, 0 failed** — 293 tests, 48 files, 1,291 expectations, 294.92s |
| PostgreSQL migrations | `bun run db:deploy:postgres` | **Pass** — 19 migrations applied, including the session-idle, email-grace and shared-rate-limit migrations |
| PostgreSQL schema check | information_schema query | **Pass** — `AuditChain`, `RateLimitBucket` and the session `lastActiveAt` column |
| PostgreSQL smoke | `bun run db:smoke:postgres` | **Pass** — tables, tenant writes, full-text search |
| PostgreSQL backend suite | `bun run test:postgres` | **285 passed, 8 skipped, 0 failed** — 293 tests, 48 files, 1,214 expectations, 218.88s |
| Audit anchor verifier | `bun run audit:verify-anchors -- --json` | **Pass** — malformed and empty stores exit 1; clean signed stores are covered by `auditAnchors.test.ts` |
| Production frontend build | `bun run build` | **Pass** — built in 3.96s |

The PostgreSQL skips are the eight tests that intentionally exercise SQLite-only behaviour: legacy migration history, SQLite migration application, SQLite table/index assertions, and date-shift SQL. They are skipped by `describe.skipIf`/provider checks, not by suppressing failures.

The idle-session (`20261206160000_session_idle_timeout`), email-grace (`20261206180000_email_verification_grace`) and shared-rate-limit (`20261206181000_shared_rate_limits`) migrations applied to both databases. New coverage includes `emailVerification.test.ts`, `securityHardening.test.ts` and the expanded `tenancy.test.ts`; the browser verification/onboarding UI was compiled but not exercised in a real browser.

## 2. PostgreSQL verification detail

### Migration

All 15 PostgreSQL migrations applied to a fresh database:

```
20261204190000_init
20261204191000_contact_search
20261204200000_team_lead
20261204210000_password_reset_link
20261204220000_workspace_preferences
20261204230000_mailbox_integration
20261205090000_mailbox_access
20261205120000_notification_mailbox
20261205150000_outbox_durability
20261205180000_mailbox_platform
20261205230000_mailbox_ops
20261206010000_mailbox_spam_idle_export
20261206120000_instance_backups
20261206130000_access_control
20261206150000_audit_hash_chain
```

Confirmed after migration:

- table `AuditChain`
- columns `AuditLog.sequence`, `AuditLog.prevHash`, `AuditLog.hash`
- unique index `AuditLog_workspaceId_sequence_key`

### Focused PostgreSQL runs

- `auditChain.test.ts` — **6 passed, 0 failed** on both SQLite and PostgreSQL, including the new limit/cursor path. TOTP enrolment, sign-in challenge and backup-code acceptance pass in the full PostgreSQL suite.
- `backups.test.ts` + `backup.test.ts` — **10 passed, 0 failed**, including the PostgreSQL custom-format dump/restore round-trip that is normally skipped without `pg_dump`.

## 3. Bugs found by the PostgreSQL run and fixed

### PG-01 — TOTP table mapping (P1)

`TwoFactor` had `@@map("twoFactor")`. SQLite resolves identifiers case-insensitively, so the mismatch with the migration-created `"TwoFactor"` table was invisible. PostgreSQL returned:

```
The table `public.twoFactor` does not exist in the current database. (P2021)
```

`/api/auth/two-factor/enable` returned 500 and the access-control test failed. Removing the `@@map` aligns Prisma with the table both migration histories create. TOTP and backup-code flows now pass on PostgreSQL. No migration was required.

### PG-02 — Prisma URL passed to libpq (P1)

In-app PostgreSQL backups failed with:

```
pg_dump: error: invalid URI query parameter: "schema"
```

`pg_dump`/`pg_restore` do not accept Prisma-only parameters (`schema`, `connection_limit`, `pool_timeout`, `socket_timeout`, `pgbouncer`). `scripts/pg-url.ts` now strips them and passes a non-public schema explicitly with `--schema`. Backup creation, verification, download and the dump/restore round-trip now pass.

### Environment capacity, not a defect

The first full PostgreSQL run hit `FATAL: sorry, too many clients already` because 44 isolated processes each open a Prisma pool against a default 100-connection server. The server was restarted with `max_connections=400`; no application change was needed.

## 4. New tests added in this programme

- `backend/tests/routePermissions.test.ts` — 45 cases locking the route permission map, including `/events`, `/attachments` and deliberate session-only routes.
- `backend/tests/localisation.test.ts` — UK defaults for new workspaces and no rewrite of the existing US workspace.
- `backend/tests/auditChain.test.ts` — concurrent linkage, tamper detection, truncation detection, the authenticated verification endpoint, and a capped run that resumes from its cursor.
- `backend/tests/sessionIdle.test.ts` — the idle/warning policy returned by `/me`, activity touching `lastActiveAt`, and revocation of only the idle session when the deadline passes.
- `backend/tests/auditAnchors.test.ts` — an immutable signed daily file, acceptance of later appends, detection of an edited anchored entry, and rejection of a rewritten anchor file.

## 5. Regressions found and corrected during earlier increments

- **Quarantine permission overreach:** a central `mailboxes.manage` mapping changed a delegated manager’s denial from 404 to 403. The mapping was removed; the router’s per-mailbox check remains authoritative.
- **SQLite chain-append timeout:** five concurrent appends exhausted SQLite’s 5-second interactive-transaction timeout. Appends are now queued per chain in-process, while the database compare-and-swap still protects multiple processes/replicas.

## 6. Not run

| Check | Reason |
| --- | --- |
| `bun run test:e2e` (Playwright) | Requires Chromium system libraries; not installed in this environment |
| Docker image build/smoke | Not required for these changes and time-intensive |
| Manual browser review | Not performed; the idle warning was compiled into the bundle but not viewed in a browser |
| Independent penetration test | External engagement, not available |
| Production deployment | Explicitly out of scope without owner approval |

## 7. Environment notes

- PostgreSQL was run from unprivileged binaries extracted into `/tmp`; the workspace did not have a system server, Docker or root access. `pg_dump`/`pg_restore` from the Ubuntu client package were extracted the same way so the backup test ran rather than skipped.
- Tests boot the real API against a throwaway database, apply every committed migration and seed the deterministic fixture.
- The SQLite suite leaves `backend/prisma/dev.db` unmodified.
- No secrets are printed in logs.
- The build writes `dist/`; no deployment was performed.
