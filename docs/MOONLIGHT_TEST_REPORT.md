# Moonlight CRM — Test Report

**Date:** 5 December 2026  
**Runtime:** Bun 1.4.5, Linux, cloud workspace  
**Database:** temporary SQLite database created from committed migrations; deterministic test fixture; local development data untouched.

## 1. Summary

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (frontend + backend) | `bun run typecheck` | **Pass** (exit 0) |
| Lint | `bun run lint` | **Pass** — 0 errors, 39 warnings, 146 files |
| Backend integration suite | `bun test --isolate --timeout 30000 backend/tests` | **280 passed, 1 skipped, 0 failed** — 281 tests across 44 files, 1,221 expectations, 201.08s |
| Production frontend build | `bun run build` | **Pass** — built in 5.55s |
| Focused audit chain tests | `bun test --isolate … backend/tests/auditChain.test.ts` | **4 passed, 0 failed** |
| Focused permission + quarantine tests | `bun test --isolate … routePermissions.test.ts quarantineReview.test.ts` | **49 passed, 0 failed** |
| Focused permission + localisation tests | `bun test --isolate … routePermissions.test.ts localisation.test.ts` | **45 passed, 0 failed** |

## 2. New tests

### `backend/tests/routePermissions.test.ts`

45 table-driven cases that lock the central route permission map:

- CRM reads/writes/deletes and record sharing.
- Reports, imports, sequences, templates and workspace settings.
- Audit read/export and user administration.
- Invitations, API keys/service accounts and backups.
- Mailboxes, conversations, outbox and attachment downloads.
- Notification stream (`/events`) now requires `records.read`.
- Deliberate session-only routes: account sessions, workspace creation/acceptance/current, health and the member settings payload.
- Quarantine routes are documented as self-enforcing (no central permission).

### `backend/tests/localisation.test.ts`

1. A newly created workspace receives `GBP`, `Europe/London`, 2 decimals, `dd/MM/yyyy`, 24-hour time, Monday week start and April fiscal start.
2. The existing seeded US workspace still has `USD`, `America/Los_Angeles` and 0 decimals, proving the change did not rewrite existing data.

### `backend/tests/auditChain.test.ts`

1. Five concurrent appends produce sequences `1..5`, a null first `prevHash`, and each entry links to its predecessor.
2. Editing an entry’s summary makes verification fail at that entry with a hash-mismatch reason.
3. Deleting the tail entry makes verification fail because the chain head no longer matches the entries.
4. `GET /api/settings/audit/verify` returns `ok: true` for the seeded workspace and reports legacy (pre-chain) rows separately.

## 3. Regressions found and corrected during this increment

### Quarantine permission overreach

First full-suite run: **275 pass, 1 skip, 1 fail**.

```
(fail) quarantine review > rejects and deletes the attachment for managers,
and denies unassigned members
Expected: 404
Received: 403
```

Cause: a central `mailboxes.manage` mapping was evaluated before the quarantine router’s own mailbox-scoped check. This changed the denial status and would have blocked delegated mailbox managers without the workspace-wide permission.

Fix: removed the central mapping for `/attachment-quarantine`, kept the router’s per-mailbox enforcement, and documented the exception in the permission map and tests.

### SQLite chain-append timeout

First audit-chain run: **1 of 4 failed** after 5,017 ms. Five concurrent appends raced the same chain head and exhausted SQLite’s 5-second interactive-transaction timeout.

Fix: serialise appends per chain inside the process while keeping the database compare-and-swap and retries for cross-process/replica writers. The focused suite then passed in 4.76 s, and the full suite passed.

## 4. Skipped test

`PostgreSQL backup and restore > round trips a custom-format dump` — skipped because the environment has no PostgreSQL URL or `pg_dump`/`pg_restore` tools. This is the only skip.

## 5. Not run in this increment

| Check | Reason |
| --- | --- |
| `bun run test:postgres` | No PostgreSQL service provisioned in this session; the schema and migrations were synced and typechecked but not executed against PostgreSQL |
| `bun run test:e2e` (Playwright) | Requires Chromium system libraries; not installed here |
| Docker image build/smoke | Not required for these code changes |
| Manual browser review | Not performed; no UI changes were made |
| Independent penetration test | External engagement, not available |
| Production deployment | Explicitly out of scope without owner approval |

## 6. Environment notes

- Tests boot the real API against a throwaway database, apply every committed migration (including the new audit-chain migration) and seed the deterministic fixture.
- The full suite leaves `backend/prisma/dev.db` unmodified.
- Logs are written to temporary files during the run; no secrets are printed.
- The build writes `dist/`; no deployment was performed.
