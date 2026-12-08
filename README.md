# Moonlight CRM

Moonlight CRM is a multi-tenant CRM for companies and teams. Each company gets an isolated workspace with its own users, contacts, companies, deals, tickets, tasks, activities, inbox, sequences, templates, reports, custom fields and audit history. The application ships with an empty database: there is no seeded demo portal, demo login, or demo reset path.

## What is included

- **Workspace isolation** — every business table carries a `workspaceId`. A Prisma client extension injects the current workspace on writes and constrains reads, updates and deletes through `AsyncLocalStorage`, so route code cannot accidentally query another tenant.
- **Onboarding** — create an account and a company workspace, or join with an invitation link. The first member of a workspace becomes its Super Admin. New workspaces start with UK defaults (GBP, Europe/London, two decimal places, `dd/MM/yyyy`, Monday week starts and an April fiscal year); existing workspaces keep their settings and can change them in Settings → Workspace preferences.
- **Roles and access control** — Super Admin, Admin and Member roles plus per-user permission overrides, record scope (`workspace`, `team` or `own`), team membership and record-level shares. Members with `users.manage` can change access, suspend accounts, revoke sessions and issue one-time reset links; members with `users.invite` can invite teammates. Only an administrator can change another administrator, and only a Super Admin can change another Super Admin. An optional workspace policy requires MFA for administrators.
- **MFA and session security** — TOTP authenticator apps with one-time backup codes, a per-account second-factor challenge, a forced-MFA policy for administrators, self-service session listing/revocation, automatic session/key revocation when an account is suspended or deleted, and a configurable idle timeout (30 minutes by default) with an in-app warning before the session is revoked.
- **Scoped API access** — service accounts and API keys with hashed secrets, public key prefixes, per-key scopes, expiry, rotation, revocation, last-used timestamps and audit entries. API keys are limited by both their scopes and their owner's permissions. The OpenAPI contract is served at `/api/openapi.json`.
- **Daily CRM** — contacts, companies, deals with pipelines and stages, tickets, tasks, notes and activity timelines, an inbox, email templates, sequences and reports with CSV export.
- **Safer imports** — CSV import validation, row-level errors, create/update modes and an import history.
- **Trash and restore** — deleting contacts, companies, deals or tickets soft-deletes them. Workspace users can restore them from Settings → Trash; admins can permanently remove them.
- **Custom fields, tags and lead scoring** — workspace-defined contact fields, per-record tags and a recalculated 0–100 lead score.
- **Mailboxes and email outbox** — a Super Admin connects shared IMAP/SMTP mailboxes with an app password or Google/Microsoft OAuth, assigns each mailbox to users or teams (with optional expiry), and can route new mail round-robin or to a team with first/next response targets. Inbound, Sent and Drafts folders sync both ways, IMAP IDLE wakes the mailbox immediately between polling passes, CRM draft edits are pushed back to the Drafts folder, read state follows the mailbox, replies and sequence steps send through the mailbox with HTML, attachments, Cc/Bcc and signatures (reply-all fills the original Cc list), and every message stays auditable in the outbox. The composer supports forward, draft autosave, undo send and scheduled send. HTML mail is rendered in a sandboxed frame with scripts and remote images blocked, and inbound Authentication-Results are summarized into a suspicious-mail badge. Bounces, complaints and unsubscribes feed a suppression list, sending limits and data-loss rules guard outbound mail, and retention plus legal hold govern how long mail is kept. Without a mailbox, email remains a logged simulation.
- **Sequence scheduler** — due sequence steps advance on a five-minute in-process schedule. Runs are recorded with counts and failures; admins can also trigger a run from the API.
- **Full-text search** — SQLite FTS5 for local development, or a PostgreSQL GIN index in production, with workspace filtering and the existing cross-object search.
- **Realtime inbox events** — authenticated server-sent events notify connected workspace clients about new messages and reminders.
- **Operational basics** — request IDs, structured JSON logs with user/workspace/API-key context and secret redaction, health/readiness checks, HSTS and security headers, origin checks for mutations, per-IP limits on reset/invite/API-key/session routes, audit log export (CSV and JSON), configurable audit retention, SQLite backup/restore scripts, PostgreSQL dump guidance, CI, Docker and Playwright checks.
- **Auditable security events** — sign-in, failed sign-in (attributed to the attempted account's workspace), sign-out, new sessions, MFA enrollment/changes/challenges, session revocation, permission denials, API-key lifecycle and API-key-attributed writes, record and mailbox exports, attachment downloads, custom-field and saved-view changes, trash restores, and workspace/role/team/mailbox-access changes.

## Requirements

- [Bun](https://bun.sh) 1.2 or newer
- SQLite for local development (built in)
- PostgreSQL 16 for a multi-instance production deployment (optional; SQLite remains supported)
- Node-compatible tooling is not required at runtime

## First-time installation

The repository ships with an empty database and no demo workspace, demo login or seed command. `backend/src/seed` is a deterministic fixture used only by the automated tests; do not load it into a real instance. The first migration creates the local SQLite database at `backend/prisma/dev.db`.

1. Install [Bun](https://bun.sh) 1.2 or newer, then install dependencies:

   ```bash
   bun install
   ```

2. Create the backend environment file and replace `BETTER_AUTH_SECRET` with a random value of at least 32 characters:

   ```bash
   cp .env.example backend/.env
   openssl rand -base64 32
   ```

3. Generate the Prisma client and apply the committed migrations to the empty database:

   ```bash
   bun run db:generate
   bun run db:deploy
   ```

4. Start the API and web app:

   ```bash
   bun run dev
   ```

`bun run dev` starts the Hono API on `http://localhost:8787` and the Vite app on `http://localhost:3000`.

## First-run onboarding

Open `http://localhost:3000` and choose **Create an account**. Enter your name, email and password, then enter a company or workspace name on the onboarding screen. There are no built-in credentials. The first account creates the first workspace and becomes its Super Admin. Later teammates join through a one-time invitation link from **Settings → Workspace & access**.

For a production first run, set `APP_ORIGIN`, `BETTER_AUTH_URL`, a random `BETTER_AUTH_SECRET`, a random `SETUP_TOKEN` of at least 16 characters and the real owner's `BOOTSTRAP_ADMIN_EMAIL` before starting the server. A fresh production instance refuses to start without the setup token unless `ALLOW_OPEN_BOOTSTRAP=true` is set deliberately. Run `bun run bootstrap:status` to confirm the empty claim state before exposing the instance.

A fresh install has no mail sender, but only its first workspace can be created without email verification. The first workspace is protected by a one-shot, database-backed claim, so concurrent verified or unverified requests cannot create two bootstrap workspaces. Once that workspace exists, later unverified signups are blocked until `SMTP_URL` is configured. Set `SETUP_TOKEN` (at least 16 random characters) to require a one-time setup secret for the first workspace, including when the creator's email is already verified. Set `BOOTSTRAP_ADMIN_EMAIL` to the real owner's email: the first workspace can only be claimed by that account, and the resulting Super Admin must enroll an authenticator before any CRM route unlocks. The consumed setup token and the bound admin are recorded in the bootstrap row. `REQUIRE_EMAIL_VERIFICATION=false` is the explicit unsafe opt-out for open, unverified signups. In production a fresh instance with no workspace and no `SETUP_TOKEN` refuses to start; when `SETUP_TOKEN` is set it also requires a valid `BOOTSTRAP_ADMIN_EMAIL`. Set `ALLOW_OPEN_BOOTSTRAP=true` only when the first public signup becoming Super Admin is intentional. The API logs startup warnings, and admins see Settings warnings, for an open bootstrap, a weak setup token, an outbox-only sender, missing mail delivery, or disabled verification. After the workspace exists, an administrator can use **Settings → Send test email** to confirm delivery to their own inbox or the configured outbox.

Use the bootstrap inspection and recovery commands before exposing a fresh instance or after an interrupted deployment:

```bash
bun run bootstrap:status
bun run bootstrap:reset-claim
bun run bootstrap:repair --workspace <id> --email <owner@example.com>
bun run bootstrap:provision --name "Acme Ltd" --email <owner@example.com>
bun run bootstrap:recover --email <owner@example.com>
```

`reset-claim` is only for an empty instance with a stuck claim. `repair` links an owner to an existing workspace that has no members, creates the default sales pipeline if needed, and marks the bootstrap complete. `provision` creates the first workspace for an existing account without opening browser onboarding.

`recover` is the post-setup path for a lost authenticator, forgotten password or expired recovery link. It operates only on the admin already recorded in `InstanceBootstrap`: it clears MFA, revokes all of that admin's sessions and API keys, marks the first-admin setup required again, and prints a fresh one-hour reset link. Running it again rotates the link and invalidates the previous one. It never creates an account and refuses while another active Super Admin exists, so recovery cannot produce a second active Super Admin. The owner resets their password through the link, then enrolls a new authenticator before the CRM unlocks.

### Mailbox setup

A Super Admin opens **Settings → Mailboxes**, adds an IMAP/SMTP mailbox with its login email and an app password, or registers a Google/Microsoft OAuth application and connects the mailbox with OAuth. Test the connection, then choose the workspace sending mode. Mailbox credentials and OAuth tokens are encrypted at rest (AES-256-GCM with a versioned key id) and are never returned by the API. Without a mailbox, email remains logged in the outbox instead of being delivered.

Each mailbox can sync its inbox, Sent and Drafts folders. Mail sent from another client is imported and reconciled with outbox rows by `Message-ID` instead of being duplicated, and reading a conversation in the CRM sets the mailbox's `\Seen` flag (best effort; disable with **Sync read state**). Routing can leave new conversations unassigned, rotate them round-robin across users with reply access, or assign them to a team; first-response and next-response targets run inside the mailbox's timezone and business hours, with a repeat escalation window, and notify the assignee and mailbox managers. Initial sync can backfill a configured number of days, and unstable missing Message-IDs get a deterministic synthetic id so refetches do not duplicate mail. Each mailbox has a configurable spam quarantine score and a sender/domain blocklist; held messages are reviewed under **Settings → Mailboxes**, where they can be released to the inbox or deleted, and are excluded from inbox lists, conversation views and search until released. A **Deliverability** check reports SPF and DMARC records and explains the DKIM selector limitation.

Attachments are checked against an allow/deny policy and executable magic bytes; blocked files are quarantined and cannot be downloaded. Set `MAILBOX_ATTACHMENT_DIR` to keep attachment content on disk instead of in the database; downloads use a short-lived signed link. Suppressed addresses are checked before an outbox row is claimed: bounces and complaints block all mail, while unsubscribe links block marketing sequences only so support can still reply. Mailbox hourly/daily send limits defer rather than fail a send. Optional retention removes old messages, while conversation and message legal holds protect their mail, attachments and related outbox rows. Reading a shared-inbox conversation is recorded in the audit log, and a mailbox with conversations cannot be deleted until its mail is exported, moved or removed. A mailbox **Export** produces a ZIP containing a manifest, conversations, contacts, every message and all clean attachment bytes; quarantined attachment bytes are listed in the manifest but never included. A pluggable attachment scanner and quarantine review let admins release or reject flagged files, and `/api/metrics` plus an optional alert webhook expose outbox, sync, SLA and realtime health.

Each mailbox is assigned to specific active users from its **Access** action. Super Admins always have full access; Admins and Members see only mailboxes assigned to them. The levels are:

- **View only** — read conversations, messages and attachments.
- **Reply & send** — view plus reply, send from the mailbox, and use its outbox.
- **Manage inbox** — reply plus assign mailbox conversations and retry failed outbox deliveries.

Access can be granted per user or per team, optionally with an expiry date, and a workspace default can apply to newly created mailboxes. Suspending a user revokes their direct grants and returns their open conversations to the unassigned queue. Only a Super Admin can grant or revoke mailbox access. On upgrade, existing active users receive reply access to mailboxes that already exist so the rollout does not hide current inboxes; new mailboxes start assigned only to the Super Admin until access is granted. Conversation assignment, reply authorization and attachment downloads are enforced by the API, not only the UI. The Email outbox is a send surface: View only users do not see its queued or failed messages, and cannot queue, send or retry mail. Mailbox access takes precedence over assignee-based team scoping for conversations in that mailbox: a shared-mailbox conversation stays visible even when it is unassigned or assigned to another team. Team scoping still governs conversations without a mailbox and all other owner-scoped records. Inbox SSE events and mailbox-scoped notifications are filtered by current access, so revoking a mailbox also stops its identifiers from reaching the user's open session and inbox. The outbox uses caller-supplied dedupe keys and `Idempotency-Key` headers for duplicate protection, retries only known transient failures with backoff, and recovers interrupted sends for review rather than blindly resending them.

### Access control, MFA and API keys

Open **Settings → Users & Teams** to edit a user's role, team, record scope and individual permissions. The built-in role provides a default permission set; saving an explicit set replaces those defaults for that user. Record scope works as follows:

- **Workspace** — every workspace record (subject to mailbox grants for mail).
- **Team** — records owned by the user's team; the workspace team-scoping setting remains the fallback for users without an explicit scope.
- **Own** — only records the user owns, plus records explicitly shared with them.

Admins and Super Admins always retain workspace-wide record scope. Open a contact, company, deal or ticket and choose **Share record** to share it with one user or one team at read or write level (the same operation is available through the record API). Shared records are additive and do not widen the user's other list queries.

Open **Settings → Security** to enroll an authenticator app. Enrollment requires the current password and a valid TOTP code; backup codes are shown once. A Super Admin can turn on **Require MFA for administrators** only after enrolling their own second factor, which prevents locking the workspace out of its highest privilege level.

Open **Settings → API access** to create a service account and issue a key. The key's scopes are limited to the permissions of the signed-in owner. Use the key as a bearer token against the documented `/api` endpoints; the token is displayed once and cannot be recovered. Prefer one key per integration, set the shortest practical expiry, and rotate or revoke it when the integration changes.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `APP_ORIGIN` | Public browser origin, e.g. `https://crm.example.com` |
| `BETTER_AUTH_URL` | Better Auth base URL; normally the same as `APP_ORIGIN`. Required in production. |
| `BETTER_AUTH_SECRET` | Session signing secret, at least 32 characters. Required in production. |
| `DATABASE_URL` | `file:./dev.db` for SQLite, or `postgresql://user:pass@host:5432/db?schema=public` |
| `DATABASE_PROVIDER` | Optional `sqlite` or `postgresql`; inferred from the URL scheme when omitted |
| `POSTGRES_PASSWORD` | Password used by `docker-compose.postgres.yml`; set in the root `.env` |
| `TRUSTED_ORIGINS` | Optional comma-separated extra allowed origins |
| `SIGNUP_ALLOWED_DOMAINS` | Optional comma-separated email domains allowed to self-register |
| `REQUIRE_EMAIL_VERIFICATION` | `bootstrap` (default) requires verification after the first workspace; an unverified account may create only the first workspace while none exists. `true`/`1` always requires verification; `false`/`0` disables it and allows open unverified signups. |
| `SETUP_TOKEN` | Optional one-time setup secret (at least 16 random characters recommended) required for the first workspace while no workspace exists, for verified and unverified accounts. It is consumed when the first workspace is created. |
| `BOOTSTRAP_ADMIN_EMAIL` | Real email of the first Super Admin. Required in production when `SETUP_TOKEN` is set; the first workspace can only be claimed by this account. The account must enroll MFA before CRM access unlocks. |
| `ALLOW_OPEN_BOOTSTRAP` | Set to `true` only to let a production instance with no workspace and no `SETUP_TOKEN` start with the first public signup open. |
| `SEQUENCE_SCHEDULER` | Set to `off` to disable the in-process scheduler |
| `MAILBOX_ENCRYPTION_KEY` | Optional 32-byte base64/hex key for mailbox credentials; falls back to `BETTER_AUTH_SECRET` |
| `MAILBOX_IDLE` | Set to `off` to disable IMAP IDLE watchers; polling still runs |
| `MAILBOX_ENCRYPTION_KEY_PREVIOUS` | Optional previous key, kept only while running `mailbox:rotate-keys` |
| `MAILBOX_ATTACHMENT_DIR` | Optional directory for attachment content; empty keeps it in the database |
| `OUTBOX_SCHEDULER` | Set to `off` to disable the durable outbox worker (not recommended) |
| `MAILBOX_SYNC` | Set to `off` to disable inbound IMAP polling |
| `MAILBOX_SYNC_INTERVAL_MS` | Poll interval in milliseconds (default `900000`; minimum `60000`) |
| `MAILBOX_ALLOW_PRIVATE_HOSTS` | Set to `true` only to allow a deliberate self-hosted mail server |
| `API_PORT` | API port (default `8787`) |
| `BACKUP_SCHEDULER` | Set to `off` to disable scheduled instance backups |
| `BACKUP_DIR` | Backup output directory (default `backups/`; Docker uses `/data/backups`) |
| `BACKUP_REMOTE_DIR` | Optional mounted offsite/remote directory for a second copy |
| `BACKUP_ENCRYPTION_KEY` | Optional AES-256-GCM key for encrypted backups (at least 16 characters) |
| `INSTANCE_ADMIN_EMAILS` | Comma-separated Super Admin emails allowed to manage backups on a multi-workspace instance, and to override plans manually when billing is configured |
| `AUDIT_RETENTION_DAYS` | Delete audit entries older than this many days; unset or `0` keeps them forever |
| `LOG_LEVEL` | `debug`, `info`, `warn` or `error`; defaults to `info` in production and `debug` elsewhere |
| `METRICS_TOKEN` | Optional bearer token for `/api/metrics`; without it a Super Admin session is required |

## Desktop app

The desktop build contains the complete CRM frontend and the Bun/Hono server as
a local sidecar, with SQLite in the operating system's application-data
directory. It opens and works without a network connection and does not require
Bun, Node, PostgreSQL or a browser extension on the user's machine.

```bash
bun install
bun run desktop:prepare   # build the SPA, compiled sidecar and empty template DB
bun run desktop:dev       # run the Electron shell against those resources
bun run desktop:build     # produce Linux AppImage and DEB packages in release/
bun run desktop:smoke     # health, SPA and graceful-shutdown check on the package
```

The Linux artifacts are written to `release/`. Windows NSIS and macOS DMG/ZIP
targets are configured in `electron-builder.yml` and must be built and signed on
their native runners. See [desktop/README.md](desktop/README.md) for local data
paths and packaging details.

The desktop app can run **local-only indefinitely**: it needs no cloud account,
server or internet connection, and all CRM data stays in its local database. A
cloud workspace can be connected later under **Settings → Desktop sync** with a
workspace API key. If the desktop already contains records, connecting asks for
explicit confirmation and uploads the local workspace into a new, empty cloud
workspace; local records stay on the computer. An interrupted upload resumes on
retry and skips records the cloud already accepted. The local server encrypts the key
at rest, streams the cloud change journal with polling as a fallback, and keeps
working through network outages with a local outbox. Credentials, sessions,
mailbox passwords, API keys and raw attachments are never copied between
instances. The loopback API is gated by a per-launch token, and the sidecar
receives its secrets over stdin rather than through its environment. The sync
protocol and security model are documented in
[docs/desktop-and-sync.md](docs/desktop-and-sync.md).

## Commands

```bash
bun run dev            # API + Vite dev servers
bun run dev:api        # API only
bun run dev:web        # Vite only
bun run typecheck      # frontend and backend TypeScript
bun run lint           # oxlint
bun run test           # backend integration tests on a temporary SQLite database
bun run test:postgres  # backend integration tests on throwaway PostgreSQL databases
bun run test:e2e       # Playwright browser suite
bun run build          # build the frontend into dist/
bun run start          # production API/static server
bun run desktop:prepare # build desktop SPA, sidecar and database template
bun run desktop:build   # package Linux AppImage and DEB desktop installers
bun run desktop:smoke   # smoke-test the packaged desktop resources
bun run db:generate    # regenerate the SQLite Prisma client
bun run db:deploy      # apply SQLite migrations; upgrades pre-rewrite databases and writes a backup
bun run db:validate    # validate both schemas and check PostgreSQL schema sync
bun run db:generate:postgres  # regenerate the PostgreSQL Prisma client
bun run db:deploy:postgres    # apply committed PostgreSQL migrations
bun run db:smoke:postgres     # verify PostgreSQL tables, writes and search
bun run mailbox:rotate-keys   # re-encrypt mailbox credentials after a key change (--dry-run first)
bun run db:backup      # write a consistent database backup to backups/
bun run bootstrap:status     # inspect workspaces, claim state and orphan workspaces
bun run bootstrap:reset-claim # clear a stuck claim on an empty instance
bun run bootstrap:repair --workspace <id> --email <email> # link an orphan's owner
bun run bootstrap:provision --name <name> --email <email> # pre-create the first workspace
bun run bootstrap:recover --email <email> # rotate a locked-out first admin's recovery link
bun run db:restore backups/<file>.db --force
```

The backend integration suite builds a fresh database from the committed migrations and seeds the deterministic **test fixture** explicitly. The fixture is never loaded by the production server.

A SQLite database created before the migration history was rewritten is upgraded in place by `bun run db:deploy`: existing tables and rows are preserved, the data is assigned to a **Migrated workspace**, and the previous admin becomes its Super Admin. The command writes a `.pre-rewrite-*.bak` backup next to the database before changing it.

## Production

Set `APP_ORIGIN`, `BETTER_AUTH_URL` and a random `BETTER_AUTH_SECRET` of at least 32 characters. The server refuses to start in production without the auth URL and secret, so a restart cannot silently generate a new signing key and sign everyone out. On a fresh production database it also refuses to start without `SETUP_TOKEN` and a valid `BOOTSTRAP_ADMIN_EMAIL`, unless `ALLOW_OPEN_BOOTSTRAP=true` is set deliberately.

### Docker

```bash
cp .env.example .env
# set BETTER_AUTH_SECRET, APP_ORIGIN, a long random SETUP_TOKEN and BOOTSTRAP_ADMIN_EMAIL
docker compose up --build
```

The container applies migrations on startup, stores SQLite data in the `moonlight-data` volume, serves the built frontend from `dist/`, and exposes port `8787`. The runtime uses the unprivileged `bun` user, and `/data` is owned by that user.

Compose passes only the variables declared in each service's `environment:` block, including the email settings (`SMTP_URL`, `SMTP_FROM`, `EMAIL_OUTBOX_DIR`, `REQUIRE_EMAIL_VERIFICATION`). Add any other setting to that block before setting it in `.env`; a Compose container does not see the rest of `.env` automatically. Restart the service after changing them.

Both image variants expose a Docker health check that calls `/api/health`; the Compose app services use the same check and the PostgreSQL service waits for its database health check. CI validates both Compose files, builds the SQLite and PostgreSQL images, and boots the SQLite image to verify `/api/health` and the built home page.

Use one application process per SQLite database. For horizontal scaling, use the PostgreSQL path below.

### PostgreSQL (recommended for multiple companies and concurrent writers)

The repository ships a separate PostgreSQL schema and migration history under
`backend/prisma/postgresql/`. The model schema is copied from
`backend/prisma/schema.prisma`; only the datasource provider changes. Run
`bun run db:sync:postgres` after changing models, and commit the generated
`schema.prisma` and migration. CI fails when the copy drifts.

Manual deployment:

```bash
export DATABASE_PROVIDER=postgresql
export DATABASE_URL='postgresql://moonlight:strong-password@db:5432/moonlight?schema=public'
bun run db:validate
bun run db:generate:postgres
bun run db:deploy:postgres
bun run start
```

Or use the PostgreSQL Compose path, which builds the image with the PostgreSQL
Prisma client and starts a health-checked database:

```bash
POSTGRES_PASSWORD='replace-with-a-strong-password' \
BETTER_AUTH_SECRET='replace-with-a-32-character-secret' \
SETUP_TOKEN='replace-with-a-long-random-setup-token' \
BOOTSTRAP_ADMIN_EMAIL='owner@example.com' \
docker compose -f docker-compose.postgres.yml up --build
```

The Docker image accepts `DATABASE_PROVIDER` as a build argument. The default
remains SQLite, so `docker compose up` is unchanged for local evaluation.

#### PostgreSQL backups

Use the PostgreSQL client tools against the database container, or the
provider-aware `bun run db:backup` / `bun run db:restore` commands:

```bash
docker compose -f docker-compose.postgres.yml exec -T db \
  pg_dump -U moonlight -d moonlight -Fc > backups/moonlight-$(date -u +%Y%m%dT%H%M%SZ).dump

docker compose -f docker-compose.postgres.yml exec -T db \
  pg_restore -U moonlight -d moonlight --clean --if-exists < backups/<file>.dump
```

The app can also run scheduled backups for PostgreSQL when the image includes the client tools (it does). Backups are written to `BACKUP_DIR`; in the PostgreSQL Compose file that is the `moonlight-backups` volume, separate from the database volume so a damaged database volume does not take the only backup with it.

### Billing

Billing is optional. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_SCALE` and `APP_ORIGIN` to enable
self-serve subscriptions. `STRIPE_TRIAL_DAYS` defaults to `14`; the catalog
publishes Growth and Scale in GBP and leaves Core free. Create monthly recurring
prices in Stripe, point a webhook at `POST /api/billing/webhook` for
`checkout.session.completed` and `customer.subscription.*`, and enable Stripe
Tax and the customer portal in the Stripe dashboard.

Card subscriptions use Stripe Checkout with automatic tax, a billing address,
tax-ID collection and promotion codes. Customers that need to pay by invoice can
start a `send_invoice` subscription with 30 days until due from the pricing page;
their plan activates once Stripe accepts the subscription and returns to Core if
it is cancelled. Manual plan assignment is restricted to an operator listed in
`INSTANCE_ADMIN_EMAILS` when billing is configured, so a customer cannot grant
itself a paid entitlement by editing the plan selector.

Public pages: `/pricing`, `/legal/eula`, `/legal/dpa` and `/legal/privacy`.

### Recovery and incident response

Use `docs/MOONLIGHT_DISASTER_RECOVERY.md` when the API crashes, a deployment fails, the database is
unavailable or a restore is required. The runbook includes the error-code lookup, request-ID log search,
severity levels, rollback/restore commands, first-admin recovery, billing webhook checks, restore drills and
the handover template for the next developer or administrator. The browser crash screen and
`/help/troubleshooting` preserve a local error reference and diagnostic report; neither uploads customer data
automatically.

### Concurrency limits

- **SQLite** is a single-writer database and this project runs the scheduler in
the API process. Run exactly one API process per SQLite file.
- **PostgreSQL** is the multi-instance path. Normal API reads and writes from
multiple replicas are safe because every business query is tenant-scoped and
PostgreSQL handles concurrent writers.
- The sequence scheduler has no distributed lease yet. Enable
`SEQUENCE_SCHEDULER` on **one** replica and set `SEQUENCE_SCHEDULER=off` on the
others; otherwise two replicas can advance the same sequence twice.
- Realtime inbox events are delivered in-process and fanned out to other
replicas through a short-lived `RealtimeEvent` table polled every two seconds.
A client can therefore receive an event from any replica without sticky
sessions; the trade-off is up to two seconds of latency for cross-replica
delivery, and the table is pruned daily.
- Auth and API rate limits are stored in the shared `RateLimitBucket` table,
so every replica counts against the same fixed window. Put a coarse limiter
at the edge as well for traffic that should not reach the origin.
- Prisma opens a per-process connection pool (default roughly `2 × CPU + 1`).
For many replicas, set `connection_limit` in `DATABASE_URL` or put PgBouncer in
transaction mode in front of PostgreSQL so the database is not overloaded.
- Migrations are applied with Prisma's migration lock. Run them once as a
deploy step (or let the container's startup command run them) before starting
additional replicas, rather than from every replica at the same instant.

### Backups and restore

The backup and restore commands choose the provider from the database URL. SQLite uses `VACUUM INTO`; PostgreSQL uses `pg_dump`/`pg_restore` custom-format dumps.

When `MAILBOX_ATTACHMENT_DIR` is set, the backup also writes a sibling `<backup>-attachments.tar.gz` containing the attachment tree and a `manifest.json` with every file's size and SHA-256. Pass `--attachments-dir` to back up a different directory, or `--skip-attachments` for a database-only backup. Restore auto-discovers the sibling archive and verifies its manifest, rejects absolute/`..` paths and symlinks, then swaps the files into place with a pre-restore safety copy. Set `MAILBOX_ATTACHMENT_DIR` or pass `--attachments-dir` on restore; use `--attachments <archive>` for a different archive and `--skip-attachments` for database-only restores. Archiving requires `tar` (override with `TAR`).

```bash
# SQLite (defaults to backend/prisma/dev.db and backups/)
bun run db:backup
# outputs something like backups/moonlight-2026-12-04T12-00-00Z.db
bun run db:restore backups/moonlight-2026-12-04T12-00-00Z.db --force

# An explicit SQLite database, output directory and attachment tree
bun run db:backup --database file:/data/moonlight.db --out backups \
  --attachments-dir /data/attachments
bun run db:restore backups/moonlight-2026-12-04T12-00-00Z.db \
  --database file:/data/moonlight.db --attachments-dir /data/attachments --force

# PostgreSQL
bun run db:backup --database "$DATABASE_URL" --out backups
bun run db:restore backups/moonlight-2026-12-04T12-00-00Z.dump \
  --database "$DATABASE_URL" --force
```

A relative Prisma URL such as `file:./dev.db` resolves against `backend/prisma`; `file:/data/...` is absolute. `--database` overrides `DATABASE_URL`, and `--out` defaults to `backups/`.

Backup files are written owner-only (`0600`) because they contain account and CRM data. SQLite restore runs `PRAGMA integrity_check`, verifies required tables, keeps a `.pre-restore-*.db` safety copy, and refuses to overwrite without `--force`. PostgreSQL restore validates the dump with `pg_restore --list`, takes an automatic `.pre-restore-*.dump` before running `pg_restore --clean --if-exists`, and also requires `--force`. PostgreSQL restores need the `pg_dump` and `pg_restore` client tools; install them or set `PG_DUMP`/`PG_RESTORE` to their paths. Attachment archives are validated and staged before the database is replaced; an existing attachment directory is kept as `<dir>.pre-restore-*`.

### In-app scheduled backups

A Super Admin of a single-workspace installation sees **Settings → Database backups**. Multi-workspace installations require the operator to list backup administrators in `INSTANCE_ADMIN_EMAILS`; this prevents one tenant's Super Admin from downloading every tenant's database.

The policy supports independent daily, weekly and monthly runs, retention counts, optional AES-256-GCM encryption (`BACKUP_ENCRYPTION_KEY`), and a second copy to `BACKUP_REMOTE_DIR` (mount an offsite/remote directory there). Every backup is verified with `restore-db.ts --verify-only`, and verification also runs on demand from the history. The scheduler uses a database lease, so PostgreSQL replicas do not create duplicate runs. `BACKUP_SCHEDULER=off` disables it.

The web app never replaces its own live database. **Restore** in the history shows the exact CLI command to run on the host after stopping the API. This keeps a restore from interrupting in-flight writes. Keep `BETTER_AUTH_SECRET`, `MAILBOX_ENCRYPTION_KEY`, and `BACKUP_ENCRYPTION_KEY` outside the backup; the database needs them to decrypt mail credentials and encrypted backup files.

### Security notes

- Sessions are cookie-based; mutating API requests from an unexpected `Origin` are rejected. Users can list and revoke their own sessions, and administrators can revoke another user's sessions.
- Security headers are set on every response, including HSTS when TLS is detected. A strict CSP is enabled when `NODE_ENV=production`.
- Sensitive routes have in-process burst limits (password reset, invite acceptance, API keys, service accounts, session management, metrics). With more than one replica, enforce the same limits at the proxy as well.
- Request logs are structured JSON with a request ID, status, duration and, once authenticated, the user, workspace and API key ids. Credential-shaped fields are redacted; audit rows never store passwords, session tokens or invite/reset secrets.
- Audit entries cover business writes, exports, attachment downloads, authentication and MFA events, session creation/revocation, permission denials and API-key lifecycle. New entries are SHA-256 hash-chained per workspace (`sequence`, `prevHash`, `hash`) and can be recomputed with `GET /api/settings/audit/verify`; verification reads in bounded batches and supports `?limit`/`?after` for resumable checks. They are readable with `audit.read`, exportable as CSV or JSON, and pruned only when `AUDIT_RETENTION_DAYS` is set. A daily HMAC-signed digest of every chain head is written to the configured `AUDIT_ANCHOR_DIR` (append-only or offsite), and `bun run audit:verify-anchors` checks those signatures and anchored chain prefixes. Do not combine audit retention with anchors.
- New passwords must be at least 12 characters. Public reset endpoints are disabled; resets are issued by an admin from Settings → Users. The reset-link copy is encrypted at rest and survives an API restart.
- Auth rate limits are enabled in Better Auth, including a dedicated two-factor rate limit and account lockout after repeated failed challenges.
- Every tenant query is workspace-scoped by the Prisma extension; add the same assertion to any raw SQL you introduce.
- Invitation tokens are random, single-use and stored as SHA-256 hashes. The plaintext link is returned only once when the invitation is created. Pending invitations expire after seven days and cannot be duplicated for the same email.
- Admin-issued password reset links are stored encrypted at rest, expire after one hour, are replaced when a newer link is issued, and are cleared after a successful reset. Tokens are never written to the audit log. Only a Super Admin can reset another administrator's password.
- API keys are shown once, stored as SHA-256 digests, scoped to an explicit permission list and workspace, and rejected when expired, revoked, disabled or no longer covered by the owner's permissions. Rotating a key revokes the old key immediately. Do not put API keys in query strings or client-side code; send them as `Authorization: Bearer` headers.
- Mailbox credentials and OAuth tokens are encrypted with AES-256-GCM under a versioned key id. To rotate `MAILBOX_ENCRYPTION_KEY`, set the new key plus `MAILBOX_ENCRYPTION_KEY_PREVIOUS` to the old one, run `bun run mailbox:rotate-keys --dry-run`, then run it for real and remove the previous key. Without a configured mailbox, email is still written to Settings → Email outbox and never delivered.
- Mailbox hosts must resolve to public addresses unless `MAILBOX_ALLOW_PRIVATE_HOSTS=true`; this blocks SMTP/IMAP SSRF. The first sync imports the most recent 50 messages per folder, never deletes mail, and only marks messages read upstream when they were read in the CRM.
- The attachment policy blocks executable extensions and magic bytes but is not a full antivirus engine. Put a real scanner in front of `scanAttachment` before accepting untrusted attachments at scale.

## Testing

```bash
bun run test          # backend integration tests on a fresh migrated SQLite database
bun run test:postgres # the same suite against throwaway PostgreSQL databases
bun run test:e2e      # requires Chromium system libraries
```

The backend suite creates a disposable database from the committed migrations and seeds it explicitly; it never reads local `dev.db` data. SQLite uses a temporary file per test process, while PostgreSQL creates a throwaway database per test process. The Playwright server uses the same fresh SQLite approach. CI in `.github/workflows/ci.yml` runs install, both schema validations, SQLite Prisma generation and migrations, typecheck, lint, the backend suite and a production build. A separate job starts PostgreSQL 16, applies the PostgreSQL migrations, runs the backend integration suite with `bun run test:postgres` and then runs `bun scripts/postgres-smoke.ts`, which checks the schema, tenant writes and PostgreSQL full-text search. The PostgreSQL suite creates one throwaway database per test process; only SQLite file-format, rewritten-history and date-shift tests are skipped in that mode. A third job runs Playwright.

## Project layout

```text
backend/src/routes        HTTP endpoints (Hono)
backend/src/lib/prisma.ts tenant scoping + AsyncLocalStorage context
backend/src/services      audit, activities, sequences, outbox, scheduler
backend/prisma            SQLite schema/migrations (db:deploy creates the local database)
backend/prisma/postgresql PostgreSQL schema and migration history
frontend/src              React/Vite application
e2e                       Playwright smoke, accessibility, keyboard and visual checks
scripts                   dev runner, E2E server, backup and restore
```

## Limitations

- SQLite with in-process scheduling is intended for a single application instance. PostgreSQL removes the single-writer limit, but the scheduler still needs one designated replica (or an external queue) and realtime delivery needs shared pub/sub for multiple replicas.
- Without a mailbox, email delivery is simulated through the outbox. With a mailbox, delivery uses the configured SMTP server. Sync, outbox and SLA jobs take a database lease, so replicas do not double-run them; realtime events fan out through a database table that each replica polls every two seconds, which trades a little latency for working without a shared broker.
- Google and Microsoft OAuth require your own OAuth application, the redirect URI shown in Settings → Mailboxes, and `APP_ORIGIN` set to the public origin.
- Team record scoping is opt-in and applies to Members only (Admins and Super Admins always see everything). Records without an owner field, such as pipelines and workspace settings, remain workspace-wide. Email verification, SSO/SAML and a hosted queue for scheduled email are not included.
