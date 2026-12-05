# Moonlight CRM — Development Changelog

All notable changes made during the audit/development programme. This file records what actually changed, not what is planned.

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
