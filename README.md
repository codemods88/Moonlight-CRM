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
| `bun test backend/tests` | Auth, authorization, migrations, seed, list and mutation tests |
| `bun run db:seed -- --reset` | Recreate the deterministic demo data |
| `bun run db:migrate` | Apply Prisma migrations |

## Stack

- **Frontend:** Vite, React 19, TypeScript, React Router, custom CSS design system, Lucide icons, Recharts, dnd-kit.
- **Backend:** Bun, Hono, TypeScript, Prisma 6, SQLite, Better Auth (email + password, persistent sessions, server-side authorization).
- **Data:** one SQLite file (`backend/prisma/dev.db`) holding users, teams, CRM records, saved views, activities, conversations, sequences, templates, imports and settings.

## Demo data

The seed creates 6 users, 3 teams, 120 companies, 400 contacts (230 company / 170 homeowner), 80 deals with the required stage distribution, 60 tickets, 110 tasks, 2,000 activities, 24 conversations, 4 sequences, 90 enrollments, 8 templates and one 42-row CSV import. Seeded dates are generated relative to the seed run and shift forward on startup for records the user has not modified. `Settings → Demo data → Reset demo data` recreates the seed and preserves the signed-in administrator.

## Notes

- Sessions are stored in SQLite; IP addresses and user agents are explicitly blanked before persistence.
- Authentication secrets are generated once into `backend/.env` if missing and are never printed.
- Money is stored as integer dollars; timestamps are stored in UTC and displayed in `America/Los_Angeles`.
- The application identifies itself as Moonlight CRM and is not affiliated with HubSpot.
