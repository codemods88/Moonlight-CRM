# Security policy

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability.

Report it privately through **GitHub Security Advisories** on this repository
(Security → Advisories → Report a vulnerability). Include:

- the affected route, component or version;
- reproduction steps or a proof of concept;
- the impact you believe it has (data disclosure, privilege escalation, etc.);
- any suggested fix or mitigation.

We aim to acknowledge a report within **3 business days**, agree on a remediation
window based on severity, and credit reporters who want attribution. Please give
us reasonable time to ship a fix before public disclosure. This project does not
currently run a paid bounty program.

## Supported versions

Security fixes are applied to the latest release on the default branch. Older
copies are not maintained; upgrade to the current version before reporting an
issue that may already be fixed.

## Scope

In scope:

- authentication, session handling and multi-factor authentication;
- workspace isolation, roles, permissions, record sharing and mailbox access;
- API key and service-account authorization;
- mail sending, syncing, attachment handling and quarantine;
- backup download/restore and audit-log handling;
- injection, SSRF, XSS, CSRF and file-upload issues in the application.

Out of scope:

- vulnerabilities that require an already-compromised host, database or
  `BETTER_AUTH_SECRET`;
- missing hardening headers on a deployment that terminates TLS incorrectly;
- rate limiting bypass that only affects a single replica (documented below);
- social engineering and physical access;
- reports produced solely by an automated scanner without a demonstrated impact.

## Security controls in this codebase

- **Tenant isolation.** Every business table carries `workspaceId`, and the
  Prisma client extension scopes reads, writes and deletes to the request's
  workspace through `AsyncLocalStorage`. Raw SQL must add the same predicate.
- **Authorization.** Role defaults plus per-user permission overrides, an
  explicit data scope (`workspace` / `team` / `own`), record shares for
  contacts, companies, deals and tickets, and mailbox grants by user or team
  with optional expiry.
- **Secrets at rest.** Invite tokens and API keys are stored as SHA-256 hashes;
  mailbox credentials, OAuth tokens, admin-issued reset links and encrypted
  backups use AES-256-GCM.
- **Authentication.** Better Auth sessions over HTTP-only, SameSite=Lax
  cookies; Origin checks on mutating requests; TOTP MFA with backup codes and
  account lockout; admin-issued, one-hour password reset links.
- **Audit trail.** Business writes, permission denials, sign-in/out, MFA
  changes, session creation/revocation, exports, mailbox configuration and
  access changes, API key lifecycle and backup operations are recorded in
  `AuditLog`. Audit rows are readable only with the `audit.read` permission and
  are exportable as CSV or JSON.
- **Logging.** Structured JSON request logs include a request ID, status,
  duration and, after authentication, the user, workspace and API key ids.
  Credential-shaped fields are redacted. Audit rows are never used as a
  substitute for secret storage.
- **Network and upload safety.** Mailbox hosts must resolve to public addresses
  (SSRF guard), attachments are checked by extension and magic bytes, blocked
  files are quarantined, and HTML mail renders in a sandboxed frame with scripts
  and remote images blocked.
- **Headers.** CSP in production, HSTS over TLS, `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and COOP.

## Known limitations

These are deliberate trade-offs or unfinished work, not undisclosed issues:

- Sessions do not store IP addresses or user agents. Active sessions can be
  listed and revoked, but a session cannot be tied to a device fingerprint.
- Rate limiting for application routes is in-process per replica. A
  multi-replica deployment must also enforce limits at the proxy or edge.
- Audit rows are stored in the application database. They are not hash-chained
  or write-once; `AUDIT_RETENTION_DAYS` prunes them when configured, and
  operators should export to immutable storage when that is required.
- Antivirus scanning is a pluggable hook, not a bundled engine.
- Email verification, SSO/SAML/OIDC, SCIM, WebAuthn/passkeys and field-level
  permissions are not included.
- Encryption at rest for ordinary CRM rows and attachment files depends on the
  database and filesystem/volume configuration.

## Operator checklist

- Set a unique, high-entropy `BETTER_AUTH_SECRET`; keep it outside backups.
- For the first Super Admin, set `SETUP_TOKEN` and `BOOTSTRAP_ADMIN_EMAIL` to the real owner; the owner must enroll MFA before the CRM unlocks.
- If the first Super Admin loses their authenticator or recovery link, run `bun run bootstrap:recover --email <owner>` from the server. It resets MFA, revokes that admin's sessions and API keys, and prints a fresh one-hour link. It never creates another account and refuses if another active Super Admin exists. Rerun it to rotate an expired link.
- Serve the app over HTTPS and set `APP_ORIGIN` to the public origin.
- Set `MAILBOX_ENCRYPTION_KEY` and `BACKUP_ENCRYPTION_KEY`; rotate with the
  documented scripts.
- Set `METRICS_TOKEN` so `/api/metrics` requires a bearer token.
- Enable **Settings → Security → MFA** for administrators, then turn on
  **Require MFA for administrators**.
- Configure `AUDIT_RETENTION_DAYS` and export audit logs to your SIEM before
  pruning; keep backups outside the application host.
- Restrict database and attachment-directory access to the application user.
