# Moonlight CRM — Disaster Recovery and Error Runbook

**Status:** operational template. Fill in the owner names and contact channels before launch.
**Last reviewed:** 6 December 2026
**Audience:** on-call administrator, instance operator, and the next developer who inherits the service.

This runbook is deliberately written against the code in this repository, not an idealized platform. It covers API crashes, startup failures, database loss, bad deployments, auth lockouts, billing webhook failures and the handover context needed after an incident.

---

## 1. Service facts

| Item | Where it lives |
| --- | --- |
| API process | `bun backend/src/index.ts` / `bun run start` |
| Health check | `GET /api/health` → `{ ok, app, db }`; `503` and `code: "DB_UNAVAILABLE"` when the database probe fails |
| Request correlation | `X-Request-Id` response header; JSON log field `requestId`; error body `requestId` |
| Structured logs | One JSON object per line on stdout/stderr, including `http.request` and `http.error` |
| Metrics | `GET /api/metrics` (bearer `METRICS_TOKEN` or an authenticated Super Admin) |
| Database | SQLite (`DATABASE_URL=file:...`) or PostgreSQL; migrations under `backend/prisma/` |
| Backups | `bun run db:backup`; schedules and restore commands in Settings → Database backups |
| Audit integrity | `GET /api/settings/audit/verify`; signed anchors via `bun run audit:verify-anchors -- --json` |
| First-admin recovery | `bun run bootstrap:status`, `bootstrap:repair`, `bootstrap:reset-claim`, `bootstrap:recover` |
| Browser crash context | Crash screen reference and `/help/troubleshooting` error history |

### Default recovery objectives

These are starting targets; the owner must approve them for the actual deployment.

- **RTO (service back):** 4 hours for a single-instance deployment.
- **RPO (maximum data loss):** 24 hours with daily backups; reduce only after a tested restore drill proves it.
- **Do not promise zero data loss** without synchronous replication and tested point-in-time recovery.

### Roles to fill in before launch

| Role | Name | Contact | Responsibility |
| --- | --- | --- | --- |
| Incident lead |  |  | Declares severity, owns the timeline and decisions |
| Instance operator |  |  | Host, database, secrets, backups, deployment access |
| Application owner |  |  | Product impact, customer communication, priority |
| Security contact |  |  | Suspected breach, key rotation, legal/regulatory escalation |
| Database owner |  |  | Restore, replication, disk and migration decisions |

If a role is unfilled, the incident lead must name an acting owner in the incident record before work starts.

---

## 2. Severity and activation

| Severity | Examples | Response |
| --- | --- | --- |
| **SEV-1** | Data loss/corruption, cross-tenant exposure, auth bypass, full outage, payment data exposure | Page incident lead and security immediately; freeze writes; preserve evidence |
| **SEV-2** | One workspace cannot sign in, checkout/webhook broken, mail delivery stopped, backups failing | Incident lead within 15 minutes; restore within the RTO |
| **SEV-3** | Single page repeatedly crashes, one integration degraded, non-critical job backlog | Triage in business hours; workaround if possible |
| **SEV-4** | Cosmetic/error-message issue with no functional loss | Normal backlog |

**Declare an incident when any of these is true:**

- `/api/health` fails for more than two consecutive checks.
- The API restart loop continues after one controlled restart.
- More than one workspace reports the same error code.
- A restore, migration, backup or audit verification fails.
- A secret, session, billing key or customer export may have been exposed.

---

## 3. First 15 minutes

Do these in order. Do not start a restore or migration in the middle of evidence collection.

1. **Open an incident record** with the UTC start time, reporter, affected workspaces, severity and incident lead.
2. **Capture the user context:** error reference, `requestId`, page/route, action, workspace, browser and local time.
3. **Check health:** `curl -fsS https://<host>/api/health` (or the internal host). Record the status and `X-Request-Id`.
4. **Check the process:** is it running, restarting, out of memory, or serving 5xx? Record the supervisor/container status.
5. **Check recent changes:** deployment commit/tag, migration, secret rotation, DNS/proxy change, Stripe price/webhook change.
6. **Check disk and database reachability** before retrying writes.
7. **Freeze risky changes:** no migrations, no “quick” database edits, no deleting logs, no force-push, no restoring over a live database.
8. **Tell users what to do:** reload once for a render crash; stop repeating a write if it may have succeeded.
9. **Assign one person to the timeline.** Record every command and decision with UTC timestamps.

### Context to capture for every incident

```text
Error reference:       MOON-YYYYMMDD-XXXXXXXX
Request ID:            <X-Request-Id or error body requestId>
Error code:            <code from the error body or crash screen>
UTC time:
Affected route/page:
Workspace / tenant:
User action:
Read or write?         Did the write succeed?
Users affected:        one / team / workspace / all
First seen:
Last successful action:
Deployment version/commit:
Recent changes:
Health response:
Relevant metrics:
Backup available?      Which backup id/path?
What has been tried:
```

Never put passwords, session cookies, API keys, mailbox credentials or full customer records into an incident ticket.

---

## 4. Error codes: lookup and first action

The API returns `{ error, code, requestId }` for errors produced through the shared error handler. Older/specialized responses may only return `error`; use the status and request log fields in that case. Client-side errors use `MOON-...` references and are visible at `/help/troubleshooting`.

| Code | Typical HTTP | Meaning | First action |
| --- | --- | --- | --- |
| `AUTH_REQUIRED` | 401 | Session missing/expired | Re-authenticate; if all users affected, check `APP_ORIGIN`, `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and proxy headers |
| `FORBIDDEN` | 403 | Role, team, mailbox or record share denied | Check the audit log for `access.denied`; verify role/team/mailbox grants |
| `MFA_REQUIRED` | 403 | Admin MFA policy blocks access | Enroll in Settings → Security; if the first Super Admin is locked out, use `bootstrap:recover` |
| `BOOTSTRAP_SETUP_REQUIRED` | 403 | First Super Admin has not completed setup | Complete setup; do not create another owner by SQL |
| `EMAIL_VERIFICATION_REQUIRED` | 403 | Account/workspace gate | Resend verification; check SMTP/outbox configuration |
| `SETUP_TOKEN_REQUIRED` | 400/403 | Fresh instance setup token missing | Check the deployment secret; never paste it into chat/logs |
| `SETUP_TOKEN_RATE_LIMITED` | 429 | Too many incorrect setup-token attempts | Wait for the window; verify the secret out of band; do not weaken the limit |
| `BOOTSTRAP_OWNER_MISMATCH` | 403 | First workspace is being claimed by the wrong account | Sign in as `BOOTSTRAP_ADMIN_EMAIL`, or correct the environment before the first claim |
| `WORKSPACE_BOOTSTRAP_IN_PROGRESS` | 409 | Concurrent first-workspace claim | Wait for the claim lease; use `bootstrap:status` before retrying |
| `WORKSPACE_BOOTSTRAP_CLAIM_LOST` | 409 | This request lost the first-workspace claim race | Refresh and check whether the workspace exists; do not create a duplicate by hand |
| `CSRF_REQUIRED` | 403 | Mutation lacks `X-Moonlight-CSRF` | Reload the app first; check a proxy/integration is not stripping the header |
| `VALIDATION_ERROR` | 400/422 | Request data rejected | Fix the input; do not retry the same payload |
| `NOT_FOUND` | 404 | Resource absent or outside tenant | Confirm the record still exists in that workspace; do not probe other tenants |
| `CONFLICT` | 409 | Unique constraint/state conflict | Refresh, reconcile the existing row, then retry deliberately |
| `PAYLOAD_TOO_LARGE` | 413 | Body exceeds limit | Reduce upload/import size; check proxy limit |
| `RATE_LIMITED` | 429 | Burst limit | Respect `Retry-After`; look for polling/retry loops |
| `DB_UNAVAILABLE` | 503 | Database health probe failed | Check DB process, credentials, network, disk, connection limit and provider status. Stop writes |
| `SERVICE_UNAVAILABLE` | 503 | Dependency/feature unavailable | Check the dependency and required configuration; do not disable the check to force a green status |
| `UPSTREAM_ERROR` | 502 | Stripe/AI/other provider response unusable | Check provider status and server log; retry later. Never expose provider secrets |
| `INTERNAL_ERROR` | 500 | Unexpected server exception | Search JSON logs for the `requestId`; preserve the first stack trace. Do not retry a write blindly |
| `PROCESS_STARTUP_FAILED` | Process | Server could not boot | Read the startup log. Typical causes: missing auth secret/origin, failed migration, unreachable DB, invalid env |
| `PROCESS_UNCAUGHT_EXCEPTION` | Process | Process exited after a fatal exception | Supervisor should restart; preserve log; investigate the first fatal stack before declaring recovery |
| `PROCESS_UNHANDLED_REJECTION` | Process | Process exited after an unhandled rejection | Same as above; look for an unawaited scheduler/HTTP promise |
| `CLIENT_RENDER_ERROR` | Browser | React page render failed | Reload; if repeatable, copy `MOON-...` report and hand it to a developer |
| `CLIENT_UNHANDLED_ERROR` | Browser | Browser event error outside the boundary | Capture browser/route/action; inspect console and API logs |
| `CLIENT_UNHANDLED_REJECTION` | Browser | Unhandled promise rejection | Capture report; check network panel and API logs |

**Fast log lookup:**

```bash
# Container deployment
docker compose logs --since=30m app | grep -F '<requestId>'

# systemd deployment
journalctl -u moonlight-crm --since '30 min ago' | grep -F '<requestId>'

# Search by error code
docker compose logs --since=1h app | grep -F 'PROCESS_STARTUP_FAILED'
```

The shared error handler logs `http.error` with `errorCode: "INTERNAL_ERROR"`, method, path, request ID and the error name/message/stack. Object keys that look like secrets are redacted by `backend/src/lib/logger.ts`, but an exception message can still contain customer data: review log excerpts before sharing them and never paste whole records into a ticket.

---

## 5. Scenario playbooks

### 5.1 Process crashed or restart loop

1. Confirm the supervisor/container is actually restarting it. A one-off exit is not a loop.
2. Read the **first** fatal startup block, not the last restart line.
3. Check for `PROCESS_STARTUP_FAILED`, `DB_UNAVAILABLE`, migration errors and missing secrets.
4. If it started after a deployment, roll back the image/tag before changing data.
5. Take a database backup if the service starts long enough to do so safely.
6. Restart once with the known-good environment. Record the request ID and commit.
7. If it repeats, stop the process, roll back, and use the database scenario below.

```bash
docker compose ps
docker compose logs --tail=200 app
docker compose restart app
curl -i https://<host>/api/health
```

Do not delete the container, volume or logs before capturing the first failure and the last successful deployment.

### 5.2 Database unavailable, locked or full

1. Stop application writes if the database is reachable but failing. Do not run migrations while it is unstable.
2. Check the database process/service and provider status.
3. Check disk: `df -h`, database volume usage, backup directory usage and attachment storage.
4. Check connection limits and pool exhaustion; confirm the app and database are on the same network.
5. For SQLite, confirm exactly **one** API process has the file open and the filesystem supports locking. An `SQLITE_BUSY`/locked database is often two writers, not corruption.
6. Restore connectivity first. Only then retry the request. Use the original idempotency/state checks; do not manually insert rows.

### 5.3 Migration or schema failure

1. Do not run the migration again blindly; read the exact statement and database error.
2. Stop extra replicas and take a fresh backup before changing anything.
3. If it is a forward-only additive migration, fix the cause and run `bun run db:deploy` (or `db:deploy:postgres`) once.
4. If a migration partially applied, restore the pre-deploy backup to a staging database, reproduce, then apply the corrected migration in the deployment window.
5. Confirm `/api/health` and the application smoke path before reopening traffic.
6. Record the schema/migration name, commit and outcome in the incident record.

### 5.4 Bad deployment: rollback

1. Freeze further deploys.
2. Record current image/tag/commit and the previous known-good one.
3. Roll back the application image/tag first. Do **not** roll back the database schema unless the migration is proven reversible and you have a tested plan.
4. If the release changed data or a migration, stop the API and restore the pre-deploy backup instead.
5. Verify `/api/health`, sign-in, one read and one harmless write.
6. Keep the failed image and logs for the post-incident review.

### 5.5 Data corruption or accidental deletion

1. **Stop the API.** Continued writes reduce the value of the last backup.
2. Declare SEV-1 if customer data or cross-tenant integrity is involved.
3. Identify the last known-good backup from Settings → Database backups or the backup run record. Prefer a verified backup; re-verify if needed.
4. Take a safety copy of the current database and attachments even if they are damaged.
5. Restore to a staging database first when possible. Verify table counts, the audit chain, one workspace and one customer portal.
6. Restore production with `bun run db:restore <path> --force` while the API is stopped. Never restore over a live database.
7. Restart, run `/api/health`, `audit:verify-anchors`, then notify the affected workspace owner.
8. Document the RPO gap: exactly which writes after the backup may be missing.

```bash
# Verify a stored backup before restoring
bun scripts/restore-db.ts backups/<file>.db --verify-only

# Stop writers, keep a safety copy, restore, then restart
bun run db:restore backups/<file>.db --force
```

The restore command validates the file, writes a pre-restore safety copy and refuses to overwrite without `--force`. PostgreSQL restores require `pg_restore`.

### 5.6 Backups failing or never verified

1. Check Settings → Database backups for the latest run and `lastError`.
2. Check `BACKUP_DIR`, permissions, disk space and `BACKUP_REMOTE_DIR`.
3. Run a manual backup and verify it:
   ```bash
   bun run db:backup
   bun scripts/restore-db.ts backups/<file> --verify-only
   ```
4. If encryption is enabled, confirm `BACKUP_ENCRYPTION_KEY` is present and backed up separately. Losing it makes historical backups unreadable.
5. Treat repeated failures as SEV-2 until a verified backup exists. A backup is not a backup until restore verification passes.

### 5.7 First Super Admin locked out

1. Confirm there is no other active Super Admin; recovery intentionally refuses to create a second one.
2. Run from the server with the application environment:
   ```bash
   bun run bootstrap:recover --email owner@example.com --origin https://<host>
   ```
3. Send the one-hour link only through an approved channel to the owner. The command rotates the previous link.
4. The owner resets the password and enrolls a new authenticator before CRM access resumes.
5. If the workspace/account is missing, stop and restore from backup; never create a replacement owner by direct SQL.

### 5.8 Billing or Stripe webhook failure

1. Check `GET /api/billing/status` from an operator account and the Settings → Billing panel.
2. Verify `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, price IDs, `APP_ORIGIN` and the webhook URL `POST /api/billing/webhook`.
3. In Stripe, inspect the event delivery and resend a failed event after the endpoint is healthy.
4. Webhook handling is signature-verified and state updates are idempotent; do not mark a customer paid or change plan rows by hand to “fix” a missing event without an incident record and reconciliation.
5. If checkout is affected, tell the customer whether they were charged before asking them to retry. Never ask for card details.
6. Reconcile plan state against Stripe, then verify a signed webhook updates the workspace and the entitlement.

### 5.9 Email outbox, mailbox sync or automation backlog

1. Check `/api/metrics` for `moonlight_outbox_oldest_queued_age_seconds`, `moonlight_mailbox_sync_stale` and the outbox status counts.
2. Confirm SMTP/outbox configuration and provider status. Never claim an email was delivered if it is only in the outbox.
3. Check for a stuck lease/job and retry through the supported UI/API; do not duplicate queued rows.
4. Preserve failed delivery records and redact message content from tickets.

### 5.10 Audit chain or anchor verification failure

1. Treat a chain/anchor mismatch as a potential integrity incident, not a display bug.
2. Preserve the database, anchor directory and logs. Do not prune audit rows.
3. Run `bun run audit:verify-anchors -- --json` and record the first broken sequence.
4. If a restore caused the mismatch, restore the matching database/anchor pair; do not “repair” hashes in place.
5. Escalate to the security owner.

### 5.11 Suspected security incident

1. Declare SEV-1, preserve evidence and avoid destructive cleanup.
2. Revoke affected sessions/API keys and rotate exposed secrets through the deployment secret store.
3. Check `access.denied`, bootstrap recovery, billing and admin actions in the audit log.
4. Do not access unrelated tenants while investigating.
5. Follow the organisation’s legal/regulatory notification process; this runbook is not legal advice.

---

## 6. Restore and rollback drills

Run this before trusting a new deployment or backup policy:

- [ ] Restore the latest SQLite/PostgreSQL backup into a clean staging directory.
- [ ] Restore the attachment archive and confirm a known attachment opens.
- [ ] Run `/api/health`, sign in, read one contact and create then delete a test record.
- [ ] Verify the audit chain and signed anchors for the restored point in time.
- [ ] Confirm the RPO gap and record the elapsed restore time.
- [ ] Confirm the previous application image can run against the restored schema.
- [ ] Revoke any temporary credentials created for the drill.

Record the date, backup id, restore duration, operator and any discrepancy. A failed drill is an operational finding, not a pass.

---

## 7. Post-incident review and handover

Complete this within two business days for SEV-1/SEV-2:

```text
Incident title:
Severity:
UTC start / detected / mitigated / resolved:
Customer impact and duration:
Affected workspaces:
Error code(s) and references:
Root cause:
Contributing factors:
Detection gap:
What worked:
What made recovery slower:
Data loss window / backup used:
Commands and changes made:
Follow-up actions (owner + due date):
Prevention test or alert added:
```

**Handover for the next developer/administrator:** include the original error code and request ID, the first stack/log line, deployment commit, schema version, environment differences (not secret values), the exact restore/rollback performed, and any temporary workaround still in place. Remove secrets and customer data before sharing.

---

## 8. Change safety checklist

Before a production change:

- [ ] Backup verified within the last 24 hours (or immediately before the change).
- [ ] A rollback image/tag is identified.
- [ ] Migrations are reviewed; schema sync check passes.
- [ ] `bun run typecheck`, lint and the relevant tests pass.
- [ ] `/api/health` is green before and after.
- [ ] Stripe webhook/secret changes are coordinated with the provider.
- [ ] One person can observe logs and one person can stop the rollout.
- [ ] The incident contact list and this runbook are reachable offline.

After the change:

- [ ] Health and one read/write path work.
- [ ] No new `http.error`, `PROCESS_*` or client crash references appeared.
- [ ] Backup schedule still runs and metrics still report.
- [ ] Deployment version/commit is recorded in the change log.

---

## 9. Errors and limitations of this runbook

- Contact names, escalation phone numbers, status-page ownership and RTO/RPO approval are intentionally blank. They must be completed by the instance owner.
- A successful `/api/health` only proves the API can query the database. It does not prove backups, mail delivery, billing webhooks or restore integrity.
- Browser error history is local to one browser and is not uploaded automatically; this is deliberate because error text can contain customer data.
- This document does not replace a threat model, penetration test, legal review or provider-specific disaster plan. It is the operational recovery baseline for this repository.
