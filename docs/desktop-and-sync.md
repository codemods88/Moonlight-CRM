# Moonlight Desktop and Live Sync

## Goal

Ship Moonlight CRM as a downloadable desktop application that runs the complete
existing web application against a local SQLite database, works with no network,
and can link to a Moonlight cloud workspace for near-real-time two-way sync.

## Architecture

```
Electron main process
  - single-instance lock
  - OS-encrypted local secrets
  - spawns the bundled Bun sidecar on a loopback port
  - hardened BrowserWindow (sandbox, context isolation, no Node in renderer)
  - blocks unexpected navigation and window creation
        |
        v
Bun + Hono sidecar (127.0.0.1 only)
  - the same API used by the web application
  - local SQLite in the OS application-data directory
  - serves the built React application
  - local change journal and sync worker
        |
        | HTTPS + workspace API key
        v
Moonlight cloud instance
  - server-authoritative workspace journal
  - authenticated snapshot, pull and push endpoints
  - SSE change notifications
```

The desktop application does not embed a second implementation of the CRM. It
runs the same server code and frontend build as the hosted application, so all
screens and permissions remain available offline.

## Why Electron

- The target machine needs no separate Bun, Node, WebView2 or WebKit runtime.
- The existing Bun/Hono server can run as a packaged sidecar without rewriting
  the backend for Node.
- Electron's security model, code-signing story and updater support are mature.
- Fully offline Windows installers for WebView-based shells lose most of their
  size advantage once an offline webview and runtime are included.

Tauri remains a future option if installer size becomes the dominant constraint,
but would require an additional Rust toolchain and a second security review.

## Sync model

The cloud workspace is authoritative. Every accepted mutation receives a
per-workspace monotonically increasing sequence number inside the same database
transaction as the change. Clients pull changes by sequence, never by timestamp.

Desktop has four local tables:

- `SyncChange` records local business mutations that still need to be pushed.
- `SyncState` stores the last fully applied cloud sequence and link metadata.
- `SyncBaseVersion` stores the last cloud version this desktop applied for a
  record, and is sent as `baseVersion` when the next local edit is pushed.
- `SyncConflict` keeps a change the cloud refused, next to the server row, until
  the user chooses which version to keep.

### Protocol

1. **Bootstrap** - the desktop downloads a consistent workspace snapshot and
   records its watermark sequence.
2. **Pull** - `/api/sync/changes?since=<seq>` returns ordered changes. The local
   app applies a complete batch and advances the cursor in one transaction.
3. **Push** - `/api/sync/push` accepts ordered operations with client-generated
   operation IDs. The server records receipts so a retry is idempotent.
4. **Live** - the desktop keeps an SSE connection to `/api/sync/stream`. An SSE
   event only wakes the puller; the journal remains the source of truth.
5. **Offline** - local writes enter the desktop journal. When connectivity
   returns, pending operations are pushed before pulling new cloud changes.

### Conflict policy

Local pushes are conflict-aware. Each desktop records the cloud version it last
applied for a record and sends it as `baseVersion`. If the cloud row moved on in
the meantime, the server refuses the operation, returns its own version and row,
and does not write the older local data over the newer edit.

- A refused change is never deleted. The desktop moves it to `SyncConflict` with
  the local payload, the server row and the error, and reports it in the desktop
  panel and in the status payload (`conflicts`). Refusals carry a cause: a stale
  version (`conflict`), an invalid payload (`validation`), or a missing related
  record (`dependency`). Missing-reference changes are retried after a minute,
  for up to thirty minutes, while the dependent record arrives, and immediately
  when another conflict is resolved or **Sync now** is pressed. **Discard my
  change** drops the local edit, restoring the cloud row when one exists.
- **Keep my version** rebases the local change on the cloud version it was
  refused against and pushes it again. **Use cloud version** applies the cloud
  row locally. If the cloud row changes again after a resolution, the next push
  conflicts again rather than overwriting it.
- Deletes are tombstones and only apply when the version still matches; deleting
  a record that was edited elsewhere is a conflict, and restoring a tombstone
  requires the matching version.
- While a record has an unsent local change, or a refused change waiting in the
  conflict queue, a pull skips that record so the local copy stays visible until
  the push or the user's choice resolves it. A newer cloud change for a skipped
  record refreshes the queued conflict, so choosing the cloud version restores
  the newest cloud copy rather than a stale one. If the cloud deletes the record
  while its conflict is queued - a delete change, or an update whose row has
  `deletedAt` set - choosing the cloud version removes the local copy instead of
  restoring a row the cloud no longer has, while keeping the local version
  restores it on top of the tombstone's version.
- Append-only records (activities, notes, comments) use client-generated IDs so
  two offline authors cannot overwrite each other.
- A client whose cursor is older than journal retention receives a `resync`
  response and bootstraps again.

### Scope

The synced workspace data is the CRM business data. The following stay local to
their environment and are never copied through the sync API:

- sessions, password hashes, MFA secrets and API keys
- mailbox credentials, OAuth tokens and SMTP settings
- workspace encryption keys and billing secrets
- raw attachment bytes (metadata can sync; bytes use signed object access)
- server logs and private operational settings

Desktop users still get the full application offline. Linking adds live sharing
of the workspace records; it does not export a cloud instance's credentials to a
laptop.

## Local-only and connecting later

A desktop is local-only until an administrator connects it. Local-only mode has
no cloud dependency: all records live in the local SQLite database and no
account, server or network is required.

Connecting a desktop that already contains records is an explicit adoption:

- The UI asks for confirmation before uploading anything.
- The destination cloud workspace must be empty of CRM records. Default users,
  pipelines and stages are allowed; existing contacts, companies, deals or other
  business rows block adoption so local data cannot overwrite a live workspace.
- Core local records are uploaded with their existing IDs, then the desktop
  imports the cloud snapshot without deleting local rows.
- An interrupted upload is resumable. The desktop stores non-secret adoption
  progress locally and retries with the same operation IDs, so the cloud skips
  records it already accepted. A retry is allowed only when every business
  record in the cloud belongs to that unfinished upload; any other record still
  triggers the empty-workspace guard.
- Local deal stages are matched to the cloud pipeline by name/order; local
deals are remapped to the cloud stage and pipeline IDs.
- Local users do not get cloud accounts. Their records are assigned to the cloud
  API-key owner, and the cloud owner can invite real users afterwards.
- Quotes, invoices, sequences and other records whose child rows are outside the
  sync scope stay on the desktop. They are not uploaded and are not deleted.
- Disconnecting removes the API key but keeps non-secret resume metadata.
  Reconnecting to the same cloud workspace with a new key resumes normal sync.
  Connecting to a different cloud still follows the empty-workspace adoption
  rule.

## Linking and security

- A desktop link uses a workspace API key created in the cloud instance, scoped
  to the permissions the desktop operator already has.
- The key is stored encrypted with the OS credential store (Electron
  `safeStorage`) and is never exposed to renderer JavaScript.
- Cloud URLs must be HTTPS. Plain HTTP is accepted only for loopback development.
- The local server binds to `127.0.0.1` and rejects non-loopback Host/Origin
  requests. The desktop uses an ephemeral port.
- Local-only mode is the default; no outbound request is made until the operator
  connects a cloud workspace.
- Every local API route except the health probe requires a random per-launch
  token, set as an HttpOnly `SameSite=Strict` cookie by the Electron main
  process. Another local process cannot use the loopback API without it.
- The auth secret and launch token are sent to the sidecar over stdin, not in
  argv or the child process environment.
- The renderer has no Node integration, no raw IPC bridge, a restrictive CSP,
  no webview tag, and no permission grants.
- IPC handlers validate the sender origin and expose only named operations.
- Sync requests always take `workspaceId` from the authenticated token, never
  from the request body. Every row is checked against the caller's workspace.
- Disconnecting deletes the encrypted token and stops the worker. Revoking the
  API key on the cloud immediately stops further sync.

## Packaging and offline delivery

- `electron-builder` produces Linux AppImage and DEB artifacts on this host.
  The AppImage uses the current runtime toolset so its launcher does not inject
  `--no-sandbox`.
- The same configuration defines Windows NSIS and macOS DMG/ZIP targets; those
  must be built and signed on their native runners.
- The offline package contains the frontend build, the Bun sidecar and the
  Prisma engine. No CDN, remote font, analytics or update check is required at
  startup.
- Auto-update is optional. A fully air-gapped installation can ignore it and
  install a newer signed package manually.
- Signing/notarization credentials are deployment-owned secrets, never committed.

## Delivery phases

1. Desktop shell, local database, offline build and installer.
2. Journal, bootstrap, pull/push API and tests.
3. Desktop sync worker, SSE wake-up, reconnect and conflict handling.
4. Cloud-link settings UI and live status.
5. End-to-end offline/link/reconnect verification and packaged smoke test.
6. Documentation, CI packaging matrix and release artifacts.

## Verification

- Typecheck, lint and production web build.
- Backend tests for sequence allocation, idempotent replay, tenant isolation,
  tombstones, retention/resync and API-key authorization.
- Desktop tests for sidecar startup/shutdown, single-instance behavior,
  encrypted link storage and offline operation.
- Playwright: create local data offline, link, verify cloud data, edit on both
  sides, reconnect and confirm no duplicates or lost records.
- Packaged smoke: launch the AppImage with no Bun installation and verify the
  app reaches its login screen and local health endpoint.
