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
4. Add shared rate limits, body-size limits and TLS at the proxy; the app’s limits are process-local.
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

After deployment, `GET /api/settings/audit/verify` (requires `audit.read`) recomputes the workspace chain. It returns `ok`, `checked`, `legacy` (pre-chain rows) and the first broken entry, if any. Run it after restoring a backup and on a schedule. The chain detects edits and truncation inside the database; copy audit exports to append-only storage for an independent anchor.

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
