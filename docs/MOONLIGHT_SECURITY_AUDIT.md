# Moonlight CRM — Security Audit

**Date:** 5 December 2026  
**Scope:** authentication, authorisation, tenant isolation, sessions, MFA, API keys, audit, file handling, email, secrets, headers, rate limits, backups.  
**Method:** source inspection plus the automated tests in `MOONLIGHT_TEST_REPORT.md`. No independent penetration test has been performed.

## 1. Security posture

Moonlight has a credible security baseline for a self-hosted or early SaaS CRM:

- Workspace isolation is enforced centrally in the Prisma client, not left to individual handlers.
- Authentication, MFA, session revocation and password reset are implemented with Better Auth, with public reset endpoints deliberately disabled.
- API keys are hashed, scoped, expiring and revocable.
- Mutating browser requests are origin-checked.
- Audit coverage is broad and API-key-attributed.
- Mailbox credentials and OAuth tokens are encrypted at rest.
- Backup files are owner-only, optionally encrypted, and verified before being trusted.
- Structured logs redact credential-shaped fields.

It is **not** yet appropriate to describe Moonlight as “enterprise-grade secure”. Email verification, idle/concurrent session controls, CSRF headers, shared rate limiting and tamper-evident audit are now implemented; API-key network controls, SSO/SCIM, field-level ACLs and independent testing are still missing.

## 2. Controls and evidence

| Control | Implementation | Evidence |
| --- | --- | --- |
| Tenant isolation | Prisma extension adds `workspaceId` to reads/writes and restricts shared records | `backend/src/lib/prisma.ts`; `backend/tests/tenancy.test.ts` |
| Role and permission checks | Central method/path permission map plus route-local sensitive checks | `backend/src/lib/permissions.ts`; `backend/tests/accessControl.test.ts` |
| Record-level sharing | Additive read/write grants, never widens list scope | `backend/src/routes/recordShares.ts`; `accessControl.test.ts` |
| Session security | HTTP-only cookie sessions, 30-day absolute expiry, 12-hour sliding refresh, 30-minute idle expiry, concurrent-session cap, last-used detail, list/revoke endpoints | `backend/src/lib/auth.ts`, `backend/src/lib/http.ts`, `backend/src/routes/account.ts` |
| MFA | TOTP enrolment requiring password, backup codes, per-account challenge, admin MFA policy, lockout after failed challenges | `backend/src/lib/authHandler.ts`; `accessControl.test.ts` |
| Password policy | 12-character minimum; public reset endpoints disabled; admin-issued, encrypted, one-hour reset links | `backend/src/lib/auth.ts`, `backend/src/routes/account.ts`; `account.test.ts` |
| API keys | SHA-256 digest storage, prefix lookup, timing-safe compare, scopes bounded by owner permissions, expiry/revocation | `backend/src/lib/apiKeys.ts`; `accessControl.test.ts` |
| API key blast radius | Keys blocked from `/account` and most `/settings` and `/workspaces` administration | `backend/src/routes/index.ts` |
| Audit | Authentication, MFA, sessions, permission denials, exports, downloads, record writes, mailbox and API-key events; SHA-256 hash chain with a verification endpoint | `backend/src/services/auditChain.ts`, `backend/src/services/recordWrite.ts`, `backend/src/lib/authHandler.ts` |
| Logging | JSON logs, request IDs, user/workspace/API-key context, deep redaction | `backend/src/lib/logger.ts`, `backend/src/server.ts` |
| CSRF | `Origin`/`Sec-Fetch-Site` rejection plus a required `X-Moonlight-CSRF` header on cookie-authenticated mutations; bearer API keys are exempt | `backend/src/server.ts`; `securityHardening.test.ts` |
| Headers | `nosniff`, `DENY` framing, referrer policy, permissions policy, COOP, HSTS over TLS, production CSP | `backend/src/server.ts` |
| Rate limits | Better Auth limits plus database-backed per-route/IP and per-API-key fixed windows shared across replicas | `backend/src/lib/rateLimit.ts`, `backend/src/routes/index.ts` |
| SSRF | Mailbox hosts must resolve to public addresses unless explicitly allowed | `backend/src/services/mailClient.ts`; `mailboxes.test.ts` |
| Uploads | Extension and magic-byte policy, quarantine, signed downloads, optional external scanner | `backend/src/services/attachmentStore.ts`; `quarantineReview.test.ts` |
| Secrets at rest | AES-256-GCM with versioned key id for mailbox credentials and reset links | `backend/src/lib/crypto.ts`, `mailbox` services |
| Backups | Consistent snapshots, integrity verification, 0600 permissions, optional encryption and offsite copy | `backend/src/services/instanceBackups.ts`; `backup.test.ts`, `backups.test.ts` |
| Cross-site email content | Sandboxed iframe, scripts and remote images blocked | `frontend/src/components/email/EmailHtml.tsx` |

## 3. Tenant isolation assessment

The tenant boundary is the strongest part of the application:

1. Every request with a workspace runs inside `runWithWorkspace`, which stores workspace, visible owner ids, mailbox grants and shared record ids in `AsyncLocalStorage`.
2. The Prisma extension injects `workspaceId` on create and constrains reads, updates, deletes and raw-ish operations.
3. Record visibility is narrowed by owner scope and then additively widened only by explicit shares.
4. Mailbox access is checked at the mailbox level for conversations, attachments, outbox and exports.
5. Tests cover cross-workspace contact access, share scope, mailbox grants and API-key scope.

Residual risk: any new raw SQL bypasses the extension. This is documented in the README and must remain a review rule.

## 4. Findings

The full register is in `MOONLIGHT_FULL_TECHNICAL_AUDIT.md`. Security-relevant items:

### Fixed in this increment

- **AUTH-01 (P1):** the central permission map did not classify `/events` or `/attachments`. `/events` now requires `records.read`; `/attachments` requires `mailboxes.read`/`mailboxes.reply`. Quarantine review stays per-mailbox because a delegated mailbox manager may not hold the workspace-wide `mailboxes.manage` permission.
- **SEC-05a (P1):** audit entries are now hash-chained per workspace, with an optimistic append that retries on cross-replica conflicts. `GET /api/settings/audit/verify` recomputes the chain in bounded batches and reports edits, gaps and head mismatches. Callers can cap a run with `limit` and resume from `nextSequence` via `after`, so a large workspace is never loaded into memory. Daily external anchoring is implemented as SEC-05b; SIEM streaming remains open.
- **PG-01 (P1):** TOTP enrolment failed on PostgreSQL because the `TwoFactor` model was mapped to a lowercase table that SQLite tolerated but PostgreSQL did not. The mapping now matches the `"TwoFactor"` table; TOTP and backup-code flows pass against PostgreSQL.
- **PG-02 (P1):** PostgreSQL backups and restores passed the Prisma URL directly to libpq, which rejected `schema`/`connection_limit`; in-app backups failed. A shared sanitiser now produces libpq-compatible targets and handles non-public schemas explicitly.
- **SEC-02a (P1):** sessions now carry `lastActiveAt`; authenticated requests older than the configurable 30-minute idle window revoke that session, and the app shell warns before the deadline with a “Stay signed in” action. Activity is written at most once a minute. The concurrent-session cap and last-used detail are implemented as SEC-02b.
- **SEC-05b (P1):** every audit-chain head is captured in a daily HMAC-SHA256-signed file under `AUDIT_ANCHOR_DIR`, created with `O_EXCL` so a day's evidence is never overwritten. Point it at append-only or offsite storage. `bun run audit:verify-anchors` rechecks every signature and each anchored chain prefix, and exits non-zero on tampering. The newest file's deletion still depends on the storage layer's immutability/offsite guarantee.
- **SEC-01 (P1):** new accounts receive a one-hour Better Auth verification link through `SMTP_URL` (or a local `EMAIL_OUTBOX_DIR` capture). Workspace creation and invitation acceptance require `emailVerified`; existing accounts were grandfathered by migration. Sign-in remains available so the link can be resent.
- **SEC-02b (P1):** the number of concurrent sessions is capped (`SESSION_MAX_ACTIVE`, default 10); the oldest sessions are revoked before a new one is created. The account session list exposes `lastActiveAt` without storing IP addresses or user agents.
- **SEC-03 (P1):** cookie-authenticated non-GET API requests now require `X-Moonlight-CSRF: 1`, in addition to the origin check. Browser API keys use a bearer token and are exempt. The frontend and test client send the header.
- **SEC-04 (P1):** fixed-window counters now live in the `RateLimitBucket` table, so limits are shared by every API replica. Bucket resets are compare-and-set and expired rows are cleaned opportunistically.
- **TEST-03 (P2):** the tenant-boundary suite now attempts cross-workspace reads, updates and deletes for contacts, companies, tasks, tickets, saved views, custom fields, settings users and search.
- **TEST-01/TEST-02 (P2):** added regression coverage so the permission map and localisation defaults cannot silently regress.

### Open

| ID | Severity | Risk |
| --- | --- | --- |
| SEC-06 | P1 | API keys have no network allowlist or per-key quota. |
| SEC-07 | P2 | Sequence scheduler has no distributed lease. |
| SEC-08 | P2 | No field-level permissions. |
| SEC-09 | P2 | No bundled antivirus; scanner is pluggable. |
| SEC-10 | P2 | No SSO/SCIM. |

## 5. Threat scenarios reviewed

| Scenario | Current outcome |
| --- | --- |
| Member guesses another workspace's record id | Blocked by workspace-scoped Prisma extension; covered by tenancy tests. |
| Member with `own` scope lists all contacts | Blocked; list queries are owner-filtered. |
| Member opens a record shared read-only and edits it | Blocked; write shares are separate. |
| API key tries to read settings or invite users | Blocked by route gate; audit-log read is the deliberate exception. |
| Leaked API key is used after revocation | Rejected; tests cover revocation. |
| Attacker submits a quarantined attachment download | Quarantine bytes are never downloadable; metadata only. |
| Attacker points a mailbox at an internal host | Rejected unless `MAILBOX_ALLOW_PRIVATE_HOSTS=true`. |
| XSS in inbound HTML email | Rendered in a sandboxed frame with scripts and remote images blocked. |
| CSRF from another origin | Rejected by Origin/Sec-Fetch-Site checks and the required `X-Moonlight-CSRF` header. |
| Stolen session cookie | Idle sessions are revoked after 30 minutes by default; the oldest sessions are also revoked once the concurrent-session cap is reached. A stolen cookie can still be used while it remains one of the newest sessions. |
| DB administrator edits audit rows | The in-database verifier detects edits unless the chain head is also rewritten; signed daily anchors in append-only/offsite storage provide an independent check. Deleting the newest anchor still relies on storage immutability. |

## 6. What cannot be claimed yet

- No independent penetration test or bug-bounty programme.
- No SOC 2, ISO 27001, DPA, subprocessor list or trust page.
- No WORM/object-lock copy or SIEM stream for the audit chain; the anchor directory’s immutability depends on the operator.
- No bundled antivirus.
- No SSO/SCIM or field-level ACL.
- No formal data-retention/erasure workflow beyond mailbox retention and account deletion.
- No security verification of the UI in a browser during this increment.

## 7. Operator checklist before commercial launch

1. Set `APP_ORIGIN`, `BETTER_AUTH_URL`, a 32+ character `BETTER_AUTH_SECRET`, `MAILBOX_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY`.
2. Run PostgreSQL, not SQLite, and run one designated scheduler replica.
3. Put TLS termination and request-size limits at the proxy; application rate limits are now shared in the database.
4. Configure an attachment scanner and fail closed.
5. Ship logs and audit exports to append-only storage.
6. Enable MFA for administrators and require it by policy.
7. Test a full restore from an encrypted backup, including attachment bytes.
8. Complete an independent penetration test and remediate P1 findings before marketing the platform as secure.
