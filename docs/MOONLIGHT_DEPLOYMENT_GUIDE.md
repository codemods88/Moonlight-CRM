# Moonlight CRM — Deployment Guide

This guide describes the repository as it exists after the 5 December 2026 increment. **No deployment was performed during the audit.** Nothing below authorises a public deployment.

## 1. Requirements

- Bun 1.2 or newer (CI uses the latest Bun).
- SQLite for a single-instance installation, or PostgreSQL 16 for multiple replicas/concurrent writers.
- A TLS-terminating reverse proxy for production.
- `pg_dump`/`pg_restore` when using PostgreSQL backups.
- Chromium system libraries only if running Playwright locally.

## 2. Required configuration

| Variable | Purpose |
| --- | --- |
| `APP_ORIGIN` | Public browser origin, e.g. `https://crm.example.com` |
| `BETTER_AUTH_URL` | Auth base URL, normally the same as `APP_ORIGIN` |
| `BETTER_AUTH_SECRET` | Random 32+ character session signing secret |
| `SETUP_TOKEN` | One-time secret for the first workspace; required on a fresh production instance |
| `BOOTSTRAP_ADMIN_EMAIL` | Real owner email bound to the first Super Admin; required with `SETUP_TOKEN` in production |
| `AUDIT_ANCHOR_DIR` | Append-only or offsite directory for daily signed audit-chain anchors |
| `AUDIT_ANCHOR_KEY` | Random 32+ character HMAC key for audit anchors; independent of the auth secret |
| `AUDIT_ANCHOR_HOUR_UTC` | Daily anchor hour, 0–23; default 2 |
| `SESSION_IDLE_MINUTES` | Idle timeout in minutes; default 30, bounded to 5–1440 |
| `SESSION_IDLE_WARNING_MINUTES` | Warning lead time in minutes; default 2, bounded below the idle timeout |
| `SESSION_MAX_ACTIVE` | Concurrent sessions per member; default 10, bounded to 1–100 |
| `SMTP_URL` | SMTP connection URL for verification mail, for example `smtps://user:pass@smtp.example.com:465` |
| `SMTP_FROM` | From address for verification mail; defaults to `Moonlight CRM <no-reply@localhost>` |
| `EMAIL_OUTBOX_DIR` | Optional local/test JSON capture instead of SMTP; never use as production delivery |
| `DATABASE_URL` | `file:./dev.db` or a PostgreSQL URL |
| `DATABASE_PROVIDER` | `sqlite` or `postgresql`; inferred when omitted |
| `TRUSTED_ORIGINS` | Optional comma-separated extra origins |
| `SIGNUP_ALLOWED_DOMAINS` | Optional self-registration domain allowlist |
| `MAILBOX_ENCRYPTION_KEY` | Optional 32-byte key for mailbox credentials; falls back to the auth secret |
| `MAILBOX_ATTACHMENT_DIR` | Optional on-disk attachment storage |
| `BACKUP_ENCRYPTION_KEY` | Optional AES-256-GCM backup key |
| `BACKUP_DIR`, `BACKUP_REMOTE_DIR` | Primary and optional offsite backup locations |
| `INSTANCE_ADMIN_EMAILS` | Super Admins allowed to manage backups on a multi-workspace instance |
| `AUDIT_RETENTION_DAYS` | Optional audit retention; unset/0 keeps forever |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error` |
| `METRICS_TOKEN` | Optional bearer token for `/api/metrics` |

Never commit secrets. Keep them in the host environment, Docker secrets or the platform secret store.

### AI Copilot (optional)

Copilot calls any OpenAI-compatible chat-completions endpoint. It resolves the provider key for every request in this order:

1. the workspace secret `AI_API_KEY`
2. the workspace secret `OPENAI_API_KEY`
3. the server environment's `OPENAI_API_KEY`

A stored workspace key shadows the server key until a Super Admin removes it from the AI Copilot page. The page shows the key source (**Workspace key** or **Server key**), a masked fingerprint of the resolved key, the model and the endpoint host, so a rotation is visible without exposing the key or the full URL.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Server-wide fallback key used when a workspace has no AI key |
| `AI_BASE_URL` | OpenAI-compatible base URL; default `https://api.openai.com/v1` |
| `AI_MODEL` | Chat model; default `gpt-4o-mini` |
| `AI_MAX_OUTPUT_TOKENS` | Maximum completion tokens per request; default 800 |
| `AI_TIMEOUT_MS` | Provider request timeout in milliseconds; default 30000 |

Check the resolved endpoint and server key from the API server's own environment before blaming the application:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  "${AI_BASE_URL:-https://api.openai.com/v1}/models" \
  -H "Authorization: Bearer ${OPENAI_API_KEY:?set OPENAI_API_KEY}"
```

`200` means the URL and key work together. `401` is a rejected key, `403` a key without access to that endpoint, `404` usually a wrong base URL (for example a missing `/v1`), and a DNS/TLS error means the API server cannot reach that host. This checks only the server key; a workspace key is never printed, so compare the host shown on the AI Copilot page and re-test with the workspace key if the source says **Workspace key**.

Provider states on the AI Copilot page:

- **Provider connected** — a key resolved; calls are billed against the workspace's monthly token budget.
- **Provider not connected** — no workspace or server key; AI requests fail with `409` until a key is stored.
- **Workspace key** — the request uses the workspace secret, which overrides the server key.
- **Server key** — the request falls back to the server's `OPENAI_API_KEY`.
- **Model and host** — the resolved `AI_MODEL` and the host part of `AI_BASE_URL`.

A Super Admin can press **Test connection** on the page to send a tiny request for a `{"ok":true}` JSON reply, parsed the same way task proposals are, and see the provider's HTTP status and host. A provider that answers but cannot return that JSON fails the check. A `400`/`404` failure also consults the provider's `/models` list and says when `AI_MODEL` is not offered there. The check runs outside the workspace token budget, so it is limited to that role; like every `/api/ai/*` route it shares the 30 requests a minute per client limit.

The same key form and **Test connection** action live in **Settings → Workspace plan** and **Settings → AI provider**. That card is not behind the Copilot entitlement, so a key can be stored and verified before the plan that uses it is assigned; its check is limited to 10 requests a minute.

Each check and each failed call is recorded for the page — time, HTTP status, host, model and the safe error text. **Last check** and **Last failure** stay visible after a reload, so an operator can confirm a fix instead of watching a toast disappear. The records never contain the key or the provider's response body.

When the provider rejects a call the API returns `502` and logs `ai.provider_failed` with the workspace, HTTP status, model and host — never the key or the provider's response body. A logged `401` means the resolved key is wrong for the resolved host: fix the key source shown on the page, or `AI_BASE_URL`/`AI_MODEL` when the host or model looks wrong.

To rotate or recover a key:

1. Store the new key with **Replace key**, or remove the workspace key with **Remove workspace key** to fall back to the server's `OPENAI_API_KEY`.
2. Press **Test connection** and confirm the fingerprint, host and status it reports.
3. If the check still fails, compare the reported host with `AI_BASE_URL` and the displayed model with `AI_MODEL`; the guide's `curl` above tests the server key alone.

The API logs `ai.config` at startup with the resolved host and model (never the key) and warns when `AI_BASE_URL` is malformed or when a server key would be sent over plain `http`.

Compatibility is limited to OpenAI-style chat completions authenticated with `Authorization: Bearer`. Azure OpenAI (which needs an `api-key` header and deployment paths) and gateways that require extra headers are not supported directly; put an OpenAI-compatible proxy in front of them.

## 3. Local setup

```bash
bun install
cp .env.example backend/.env
# set BETTER_AUTH_SECRET (openssl rand -base64 32)
bun run db:generate
bun run db:deploy
bun run dev
```

API: `http://localhost:8787`; Vite: `http://localhost:3000`.

### First-admin recovery

If the first Super Admin loses their authenticator or their one-hour password-reset link expires, run this on the server with the application's environment loaded:

```bash
bun run bootstrap:recover --email owner@example.com --origin https://crm.example.com
```

The command clears the bound admin's MFA, revokes their sessions and API keys, marks first-admin setup required again, and prints a fresh reset link. Running it again rotates the link and invalidates the old one. It never creates an account and refuses when another active Super Admin exists. The owner resets their password through the link and enrolls a new authenticator before CRM access resumes.

New workspaces created through onboarding now start with GBP, `Europe/London`, two decimal places, `dd/MM/yyyy`, 24-hour time and Monday week starts. Existing workspaces are not modified by this change; their settings remain editable under **Settings → Workspace preferences**.

## 4. Database deployment

### SQLite

```bash
bun run db:validate
bun run db:generate
bun run db:deploy
bun run start
```

Run exactly one API process per SQLite file. `db:deploy` upgrades pre-migration-history databases in place and writes a backup first.

### PostgreSQL

```bash
export DATABASE_PROVIDER=postgresql
export DATABASE_URL='postgresql://user:pass@host:5432/moonlight?schema=public'
bun run db:validate
bun run db:generate:postgres
bun run db:deploy:postgres
bun run start
```

The SQLite and PostgreSQL schemas must stay in sync (`bun run db:sync:postgres`; CI checks drift).

## 5. Docker

```bash
cp .env.example .env
# set BETTER_AUTH_SECRET, APP_ORIGIN
docker compose up --build
```

PostgreSQL:

```bash
POSTGRES_PASSWORD='...' \
BETTER_AUTH_SECRET='...' \
docker compose -f docker-compose.postgres.yml up --build
```

The container applies migrations, serves the built frontend and exposes `8787`. The health check calls `/api/health`.

## 6. Production checklist

1. Run PostgreSQL and set `connection_limit` or use PgBouncer.
2. Run migrations once as a deploy step, before additional replicas start.
3. Designate one replica for the sequence scheduler; set `SEQUENCE_SCHEDULER=off` elsewhere.
4. Add body-size limits and TLS at the proxy; application rate limits are shared in the database.
5. Set a strong `BETTER_AUTH_SECRET`; production refuses to start without the auth URL and secret.
6. Configure an attachment scanner and treat failures as quarantined.
7. Send logs, audit exports and backups to append-only/offsite storage.
8. Verify `/api/health` and `/api/metrics`.
9. Run a restore drill, including the attachment archive, before trusting backups.

## 7. Backups and restore

```bash
bun run db:backup
bun run db:restore backups/<file>.db --force          # SQLite
bun run db:restore backups/<file>.dump --force        # PostgreSQL
```

Backups are written owner-only and optionally encrypted. Restore validates the file, writes a pre-restore safety copy and refuses to overwrite without `--force`. PostgreSQL restore needs `pg_restore`.

## 8. Audit chain verification

After deployment, `GET /api/settings/audit/verify` (requires `audit.read`) recomputes the workspace chain. It returns `ok`, `checked`, `legacy` (pre-chain rows), the first broken entry if any, and `truncated`/`nextSequence` when a run was capped. The check reads entries in bounded batches, so it never loads the whole log into memory. Omit the query parameters to verify the whole chain; pass `?limit=N` (1–10,000) to cap one run and `?after=<nextSequence>&limit=N` to resume it. Run it after restoring a backup and on a schedule.

### Daily signed anchors

Set `AUDIT_ANCHOR_DIR` to an append-only mount or offsite replica and `AUDIT_ANCHOR_KEY` to a random 32+ character secret kept separately from `BETTER_AUTH_SECRET`. Once per UTC day after `AUDIT_ANCHOR_HOUR_UTC` (default 02:00), the server writes one HMAC-signed file containing every workspace's chain sequence and head hash. Existing files are never overwritten.

Verify the anchor files from cron or incident response:

```bash
bun run audit:verify-anchors -- --json
```

The command exits non-zero if a signature is invalid, an anchored chain entry no longer matches, or the store contains no anchor files. Keep `AUDIT_ANCHOR_KEY` stable and backed up: losing it means historical anchors can no longer be verified. Do not enable `AUDIT_RETENTION_DAYS` while anchors are in use; pruning old chain entries makes their anchors unverifiable, and deletion would otherwise look like tampering.

## 9. Verification after deployment

```bash
curl -fsS https://crm.example.com/api/health
curl -fsS https://crm.example.com/ | grep 'id="root"'
```

Then sign in, create a workspace, add a contact and confirm the audit log records it. Do not publish publicly without explicit owner approval.

## 10. Rollback

- Application: redeploy the previous image/tag. The audit-chain migration is additive (nullable columns plus a new table), so an older application version continues to work.
- Data: stop the API, restore the pre-deploy backup, restart. Never restore over a live database.
- The UK-default change affects only newly created workspaces; rolling back the application does not require touching existing data.
- The audit chain starts at sequence 1 for new entries; pre-chain rows remain readable as legacy entries.

## 11. Incident and disaster recovery

Use `docs/MOONLIGHT_DISASTER_RECOVERY.md` for crash recovery, error-code lookup, log/request-ID searches,
database restore, rollback, auth lockout, billing webhook failures and the post-incident handover. The browser
crash screen shows a `MOON-...` reference and the public `/help/troubleshooting` page keeps the last 20
browser-side reports locally for copying into a support ticket. Fill in the runbook's owner/contact table and
approve its RTO/RPO targets before launch.
