# Moonlight CRM Desktop

The desktop application bundles the existing Moonlight CRM frontend and Bun/Hono
server. It runs against a local SQLite database and does not need Bun, Node or a
database server installed on the user's machine.

## Development

```bash
bun install
bun run desktop:prepare   # builds dist/, the sidecar and the empty template DB
bun run desktop:dev       # launches Electron against the prepared sidecar
```

The development shell uses the same paths as the packaged app:

- packaged sidecar: `resources/sidecar/moonlight-server`
- packaged web build: `resources/web`
- first-run database template: `resources/template/moonlight.db`

## Build and package

```bash
bun run desktop:build
bun run desktop:smoke
```

`desktop:build` creates Linux AppImage and DEB artifacts in `release/`. The
same `electron-builder.yml` defines Windows NSIS and macOS DMG/ZIP targets; build
those on their native runners. Signing and notarization credentials are supplied
by the release environment and are never committed.

The AppImage smoke test runs the sidecar from the extracted AppImage, checks the
health endpoint and SPA, verifies the per-launch API token gate, confirms the
launcher does not pass `--no-sandbox`, and shuts the sidecar down through its
stdin control channel. A GUI launch requires a display server (use Xvfb in CI).

## Local data and secrets

- Data: Electron `app.getPath("userData")/moonlight.db`
- Logs: `app.getPath("userData")/logs/desktop.log`
- Local auth secret: `app.getPath("userData")/local-secret.json`
- The sidecar binds only to `127.0.0.1` on an ephemeral port.
- The auth secret and a random per-launch API token are sent to the sidecar over
  stdin, never through its environment or command line. The Electron main
  process sets the token as an HttpOnly, `SameSite=Strict` cookie; every local
  API route except `/api/health` rejects requests without it.
- The window is sandboxed with context isolation, no Node integration, no webview
  tag and blocked navigation/window creation.
- The local auth secret is encrypted with Electron `safeStorage`. On a Linux
  desktop without Secret Service/KWallet, Electron cannot encrypt it; the app
  falls back to a `0600` file and logs an explicit warning. Never claim that
  fallback is OS-keychain encryption.
- The SQLite database is not itself encrypted. Full-disk encryption (FileVault,
  BitLocker or LUKS) remains the recommended protection for CRM data at rest.

## Cloud linking

Open **Settings → Desktop sync**, enter the public HTTPS URL of a Moonlight
cloud instance and a workspace API key created under **Settings → API access**
in that cloud workspace. The desktop validates the key against
`/api/sync/status`, stores it encrypted in the local database with a key derived
from the OS-protected local auth secret, and starts the sync worker.

The desktop must be linked before it contains local business records; this
avoids silently overwriting offline work during the initial cloud snapshot.
Once linked, the local journal is pushed idempotently and cloud journal changes
are applied locally. The worker keeps a live SSE connection and falls back to
polling while the connection is down. Business records continue to work offline
and are queued in the local journal.

Mailbox passwords, OAuth tokens, API keys, sessions, billing secrets and raw
attachment bytes are not replicated. Read-only users and pipeline stages are
imported so records display correctly, but user administration remains a cloud
operation. The journal currently covers the core CRM records listed in
[docs/desktop-and-sync.md](../docs/desktop-and-sync.md); mail, attachment bytes
and every financial child row are not part of the first sync scope.

## Upgrades

The package ships an empty, migrated database template. Existing user databases
are not replaced on launch. Schema upgrades for existing installations must run
the committed migrations before the sidecar starts; do not silently overwrite a
user's database with a newer template.
