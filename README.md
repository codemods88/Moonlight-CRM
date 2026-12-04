# Moonlight CRM

Moonlight CRM is a full-stack demo CRM for **Brightwave Solar**, a fictional solar and home-battery installer in Sacramento, California. All people, companies, emails, phone numbers and messages are fictional; every email address uses a reserved `.example` domain. Emails and sequence steps are **logged to timelines only** — nothing is ever sent.

## Demo login

| | |
| --- | --- |
| URL | http://localhost:3000 |
| Email | `dana.whitfield@brightwavesolar.example` |
| Password | `hubspot-demo` |

Dana Whitfield is the seeded Super Admin. The login screen also has a one-click demo login button.

A public `/signup` page creates email + password accounts with the **Member** role only. Elevated roles are assigned by a Super Admin in Settings → Users & Teams; the server enforces the member role at registration.

## Requirements

- [Bun](https://bun.sh) 1.4 or newer
- No external database or email provider is required

## Run locally

```bash
bun install
bun run dev
```

`bun run dev` starts the Hono API on `http://localhost:8787` and the Vite app on `http://localhost:3000`. Vite proxies `/api` to the API. The SQLite database is committed at `backend/prisma/dev.db`, so the demo portal is populated on first start. If the database has no pipelines, the deterministic Brightwave Solar seed runs automatically.

To use a fresh database:

```bash
bun run db:migrate
bun run db:seed -- --reset
```

## Scripts

| Command | Purpose |
| --- | --- |
| `bun run dev` | API + web dev servers |
| `bun run dev:api` | API only (port 8787) |
| `bun run dev:web` | Vite only (port 3000) |
| `bun run build` | Production frontend build |
| `bun run typecheck` | Frontend and backend TypeScript |
| `bun run lint` | oxlint over frontend and backend source |
| `bun run test` | Auth, authorization, migrations, seed, list, mutation, audit, export and notification tests (isolated per file) |
| `bun run test:e2e` | Playwright smoke, keyboard and axe accessibility checks (run `bunx playwright install chromium` once) |
| `bun run db:backup` | Write a consistent SQLite backup into `backups/` |
| `bun run db:seed -- --reset` | Recreate the deterministic demo data |
| `bun run db:migrate` | Apply Prisma migrations |

## Stack

- **Frontend:** Vite, React 19, TypeScript, React Router, custom CSS design system, Lucide icons, Recharts, dnd-kit.
- **Backend:** Bun, Hono, TypeScript, Prisma 6, SQLite, Better Auth (email + password, persistent sessions, server-side authorization).
- **Data:** one SQLite file (`backend/prisma/dev.db`) holding users, teams, CRM records, saved views, activities, conversations, sequences, templates, imports and settings.

## Demo data

The seed creates 6 users, 3 teams, 120 companies, 400 contacts (230 company / 170 homeowner), 80 deals with the required stage distribution, 60 tickets, 110 tasks, 2,000 activities, 24 conversations, 4 sequences, 90 enrollments, 8 templates and one 42-row CSV import. Seeded dates are generated relative to the seed run and shift forward on startup for records the user has not modified. `Settings → Demo data → Reset demo data` recreates the seed and preserves the signed-in administrator.

## Accounts, access and audit

- Public signup always creates a **Member**; only admins can change roles or teams. Admins can suspend an account (which revokes its sessions), force a sign-out, or delete a member; owned records transfer to the acting admin before deletion.
- Password resets are admin-issued because this demo never sends email. An admin uses **Settings → Users & Teams → Reset link** and sends the generated one-time link manually. The link lands on `/reset-password`; `/profile` covers changing a password, reviewing/revoking sessions and self-deletion (records transfer to a Super Admin).
- Audit entries are admin-only. Settings supports text/action filters, pagination and CSV export. Signups, sign-ins (including failures), sign-outs, role changes, record mutations and demo resets are recorded; access changes store before/after metadata.
- Public auth endpoints are rate-limited (Better Auth), and `SIGNUP_ALLOWED_DOMAINS` can restrict registration to approved email domains.

## Exports and automation

- Contacts, companies, deals and tickets export the current filtered view as CSV; the reports page exports its underlying deal rows.
- **Process due steps** on a sequence advances each active enrollment at most one step per call, logs a simulated timeline activity, creates a task for manual steps and writes an audit entry. Nothing is ever emailed.
- Notifications include one deduplicated reminder per overdue task and refresh in the top bar every minute while the tab is visible.

## Operations

- `GET /api/health` checks SQLite and returns 503 when the database is unavailable. Responses carry `X-Request-Id`, and one structured log line is written per request.
- The API stops accepting connections, closes the server and disconnects Prisma on `SIGTERM`/`SIGINT`.
- `bun run db:backup` checkpoints the WAL and writes a verified copy under `backups/` (gitignored).

## Notes

- Sessions are stored in SQLite; IP addresses and user agents are explicitly blanked before persistence.
- Authentication secrets are generated once into `backend/.env` if missing and are never printed.
- Money is stored as integer dollars; timestamps are stored in UTC and displayed in `America/Los_Angeles`.
- The application identifies itself as Moonlight CRM and is not affiliated with HubSpot.
