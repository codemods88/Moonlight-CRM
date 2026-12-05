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

It is **not** yet appropriate to describe Moonlight as “enterprise-grade secure”. Email verification, idle session expiry, CSRF tokens, shared rate limiting, tamper-evident audit and independent testing are still missing.

## 2. Controls and evidence

| Control | Implementation | Evidence |
| --- | --- | --- |
| Tenant isolation | Prisma extension adds `workspaceId` to reads/writes and restricts shared records | `backend/src/lib/prisma.ts`; `backend/tests/tenancy.test.ts` |
| Role and permission checks | Central method/path permission map plus route-local sensitive checks | `backend/src/lib/permissions.ts`; `backend/tests/accessControl.test.ts` |
| Record-level sharing | Additive read/write grants, never widens list scope | `backend/src/routes/recordShares.ts`; `accessControl.test.ts` |
| Session security | HTTP-only cookie sessions, 30-day absolute expiry, 12-hour sliding refresh, list/revoke endpoints | `backend/src/lib/auth.ts`, `backend/src/routes/account.ts` |
| MFA | TOTP enrolment requiring password, backup codes, per-account challenge, admin MFA policy, lockout after failed challenges | `backend/src/lib/authHandler.ts`; `accessControl.test.ts` |
| Password policy | 12-character minimum; public reset endpoints disabled; admin-issued, encrypted, one-hour reset links | `backend/src/lib/auth.ts`, `backend/src/routes/account.ts`; `account.test.ts` |
| API keys | SHA-256 digest storage, prefix lookup, timing-safe compare, scopes bounded by owner permissions, expiry/revocation | `backend/src/lib/apiKeys.ts`; `accessControl.test.ts` |
| API key blast radius | Keys blocked from `/account` and most `/settings` and `/workspaces` administration | `backend/src/routes/index.ts` |
| Audit | Authentication, MFA, sessions, permission denials, exports, downloads, record writes, mailbox and API-key events; SHA-256 hash chain with a verification endpoint | `backend/src/services/auditChain.ts`, `backend/src/services/recordWrite.ts`, `backend/src/lib/authHandler.ts` |
| Logging | JSON logs, request IDs, user/workspace/API-key context, deep redaction | `backend/src/lib/logger.ts`, `backend/src/server.ts` |
| CSRF | `Origin`/`Sec-Fetch-Site` rejection for non-GET `/api` requests plus SameSite cookies | `backend/src/server.ts` |
| Headers | `nosniff`, `DENY` framing, referrer policy, permissions policy, COOP, HSTS over TLS, production CSP | `backend/src/server.ts` |
| Rate limits | Better Auth limits plus per-route/IP and per-API-key fixed windows | `backend/src/lib/rateLimit.ts`, `backend/src/routes/index.ts` |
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
- **SEC-05a (P1):** audit entries are now hash-chained per workspace, with an optimistic append that retries on cross-replica conflicts. `GET /api/settings/audit/verify` recomputes the chain and reports edits, gaps and head mismatches. External anchoring/SIEM remains open as SEC-05b.
- **TEST-01/TEST-02 (P2):** added regression coverage so the permission map and localisation defaults cannot silently regress.

### Open

| ID | Severity | Risk |
| --- | --- | --- |
| SEC-01 | P1 | Unverified email addresses can register and be invited. |
| SEC-02 | P1 | Stolen sessions remain valid for up to 30 days of activity; no idle timeout or session cap. |
| SEC-03 | P1 | CSRF protection is origin-based, with no token. |
| SEC-04 | P1 | Rate limits are per process and multiply with replicas. |
| SEC-05b | P1 | The chain is not anchored outside the database, so a DB administrator who rewrites rows and the chain head can forge it. |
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
| CSRF from another origin | Rejected by Origin/Sec-Fetch-Site checks; token still recommended. |
| Stolen session cookie | Valid until expiry or admin/user revocation; idle timeout missing. |
| DB administrator edits audit rows | Detectable by the verifier unless the chain head is also rewritten; external anchoring/WORM still missing. |

## 6. What cannot be claimed yet

- No independent penetration test or bug-bounty programme.
- No SOC 2, ISO 27001, DPA, subprocessor list or trust page.
- No external anchor, WORM copy or SIEM stream for the audit chain.
- No bundled antivirus.
- No SSO/SCIM or field-level ACL.
- No formal data-retention/erasure workflow beyond mailbox retention and account deletion.
- No security verification of the UI in a browser during this increment.

## 7. Operator checklist before commercial launch

1. Set `APP_ORIGIN`, `BETTER_AUTH_URL`, a 32+ character `BETTER_AUTH_SECRET`, `MAILBOX_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY`.
2. Run PostgreSQL, not SQLite, and run one designated scheduler replica.
3. Put shared rate limits, TLS termination and request-size limits at the proxy.
4. Configure an attachment scanner and fail closed.
5. Ship logs and audit exports to append-only storage.
6. Enable MFA for administrators and require it by policy.
7. Test a full restore from an encrypted backup, including attachment bytes.
8. Complete an independent penetration test and remediate P1 findings before marketing the platform as secure.
