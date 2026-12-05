/**
 * Restores a backup produced by `bun run db:backup`.
 *
 * SQLite backups are validated with PRAGMA integrity_check and required tables.
 * PostgreSQL backups are validated with pg_restore --list. Both paths require
 * --force and keep a pre-restore copy/dump before replacing live data.
 *
 * A sibling -attachments.tar.gz is restored automatically when present. Set
 * MAILBOX_ATTACHMENT_DIR or pass --attachments-dir; use --attachments for a
 * different archive and --skip-attachments for database-only restores.
 *
 * Usage:
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.dump --database postgresql://... --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db --database file:/data/moonlight.db --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db --attachments-dir /data/attachments --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db.enc --verify-only
 *
 * Encrypted backups are detected by their header and need the same
 * BACKUP_ENCRYPTION_KEY that created them. --verify-only validates the
 * database and sibling attachment archive without changing live data.
 */
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { libpqTarget } from "./pg-url";
import {
  attachmentsArchiveFor,
  discardPreparedRestore,
  installAttachments,
  prepareAttachmentsRestore,
  verifyAttachmentsArchive,
  type PreparedAttachmentRestore,
} from "./attachment-archive";
import { decryptBackupToTemporary, isEncryptedBackup } from "./backup-crypto";
import { loadBackendEnv } from "./load-env";

loadBackendEnv();

const root = resolve(import.meta.dir, "..");
const prismaDir = join(root, "backend", "prisma");

type Provider = "sqlite" | "postgresql";

type Options = {
  source?: string;
  database?: string;
  attachments?: string;
  attachmentsDir?: string;
  skipAttachments: boolean;
  force: boolean;
  verifyOnly: boolean;
};

function usage(): never {
  console.error(
    "Usage: bun scripts/restore-db.ts <backup-file> [--database <path-or-url>] " +
      "[--attachments <archive>] [--attachments-dir <dir>] [--skip-attachments] " +
      "[--verify-only] --force",
  );
  process.exit(1);
}

function parseOptions(argv: string[]): Options {
  const options: Options = { force: false, skipAttachments: false, verifyOnly: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") usage();
    if (arg === "--force") {
      options.force = true;
      continue;
    }
    if (arg === "--verify-only") {
      options.verifyOnly = true;
      continue;
    }
    if (arg === "--skip-attachments") {
      options.skipAttachments = true;
      continue;
    }
    if (arg === "--attachments" || arg === "--attachments-dir") {
      const value = argv[index + 1];
      if (!value) usage();
      if (arg === "--attachments") options.attachments = value;
      else options.attachmentsDir = value;
      index += 1;
      continue;
    }
    if (arg === "--database") {
      options.database = argv[index + 1];
      if (!options.database) usage();
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`[restore] unknown argument: ${arg}`);
      usage();
    }
    if (options.source) {
      console.error("[restore] only one backup file may be supplied.");
      usage();
    }
    options.source = arg;
  }
  if (!options.source) usage();
  return options;
}

function providerFor(database: string): Provider {
  return /^postgres(ql)?:\/\//i.test(database) ? "postgresql" : "sqlite";
}

function sqlitePath(database: string): string {
  if (!database.startsWith("file:")) return resolve(process.cwd(), database);
  let path = database.slice("file:".length);
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep the raw path when it is not percent-encoded */
  }
  if (path.startsWith("///")) path = path.slice(2);
  if (path.startsWith("/")) return resolve(path);
  return resolve(prismaDir, path);
}

function configuredDatabase(explicit?: string): string {
  return explicit ?? process.env.DATABASE_URL ?? `file:${join(prismaDir, "dev.db")}`;
}

function stamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[:]/g, "-");
}

function binary(envName: "PG_DUMP" | "PG_RESTORE", fallback: string): string {
  const configured = process.env[envName]?.trim();
  const command = configured || fallback;
  try {
    const probe = Bun.spawnSync({
      cmd: [command, "--version"],
      stdout: "ignore",
      stderr: "ignore",
    });
    if (probe.exitCode === 0) return command;
  } catch {
    /* fall through to the actionable error below */
  }
  throw new Error(
    `${envName === "PG_DUMP" ? "pg_dump" : "pg_restore"} was not found. ` +
      `Install the PostgreSQL client tools or set ${envName} to the binary path.`,
  );
}

function validateSqliteBackup(source: string, live: string): void {
  if (resolve(source) === resolve(live)) {
    throw new Error("backup file and live database are the same path");
  }
  if (statSync(source).size < 1024) {
    throw new Error("backup file is too small to be a database");
  }

  const backup = new Database(source, { readonly: true });
  try {
    const integrity = backup.query("PRAGMA integrity_check").get() as
      | { integrity_check: string }
      | null;
    if (integrity?.integrity_check !== "ok") {
      throw new Error(
        `backup integrity check failed: ${integrity?.integrity_check ?? "unknown"}`,
      );
    }
    const tables = backup.query(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all() as { name: string }[];
    for (const required of ["Workspace", "User", "Contact", "_prisma_migrations"]) {
      if (!tables.some((table) => table.name === required)) {
        throw new Error(`backup is missing required table ${required}`);
      }
    }
  } finally {
    backup.close();
  }
}

function restoreSqlite(source: string, database: string): void {
  const live = sqlitePath(database);
  validateSqliteBackup(source, live);
  mkdirSync(dirname(live), { recursive: true });

  const safety = `${live}.pre-restore-${Date.now()}.db`;
  if (existsSync(live)) {
    // Checkpoint a live WAL first so the safety copy is not missing writes.
    const current = new Database(live);
    try {
      current.run("PRAGMA wal_checkpoint(FULL)");
    } finally {
      current.close();
    }
    copyFileSync(live, safety);
    try {
      chmodSync(safety, 0o600);
    } catch {
      /* non-POSIX filesystems may not support chmod */
    }
  }
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${live}${suffix}`, { force: true });
  copyFileSync(source, live);
  console.log(`[restore] restored ${basename(source)} to ${live}`);
  if (existsSync(safety)) console.log(`[restore] previous database saved at ${safety}`);
}

async function validatePostgresBackup(source: string): Promise<void> {
  const pgRestore = binary("PG_RESTORE", "pg_restore");
  const list = Bun.spawn({
    cmd: [pgRestore, "--list", source],
    stdout: "ignore",
    stderr: "pipe",
  });
  const listCode = await list.exited;
  if (listCode !== 0) {
    const stderr = await new Response(list.stderr).text();
    throw new Error(
      `backup is not a readable PostgreSQL custom-format dump${
        stderr.trim() ? `: ${stderr.trim()}` : ""
      }`,
    );
  }
}

async function restorePostgres(source: string, database: string): Promise<void> {
  const pgDump = binary("PG_DUMP", "pg_dump");
  const pgRestore = binary("PG_RESTORE", "pg_restore");
  const target = libpqTarget(database);
  await validatePostgresBackup(source);

  // Snapshot the current database before pg_restore --clean removes objects.
  const safety = join(
    dirname(source),
    `${basename(source, ".dump")}.pre-restore-${stamp()}.dump`,
  );
  const snapshotArgs = [
    pgDump,
    "--format=custom",
    "--no-owner",
    "--no-privileges",
    "--no-password",
    `--file=${safety}`,
  ];
  if (target.schema) snapshotArgs.push(`--schema=${target.schema}`);
  snapshotArgs.push(target.url);
  const snapshot = Bun.spawn({
    cmd: snapshotArgs,
    stdout: "inherit",
    stderr: "inherit",
    env: target.password ? { ...process.env, PGPASSWORD: target.password } : process.env,
  });
  const snapshotCode = await snapshot.exited;
  if (snapshotCode !== 0) {
    rmSync(safety, { force: true });
    throw new Error(`could not create the pre-restore PostgreSQL dump (status ${snapshotCode})`);
  }
  try {
    chmodSync(safety, 0o600);
  } catch {
    /* non-POSIX filesystems may not support chmod */
  }

  const restoreArgs = [
    pgRestore,
    "--clean",
    "--if-exists",
    "--no-owner",
    "--no-privileges",
    "--no-password",
  ];
  if (target.schema) restoreArgs.push(`--schema=${target.schema}`);
  restoreArgs.push(`--dbname=${target.url}`, source);
  const restore = Bun.spawn({
    cmd: restoreArgs,
    stdout: "inherit",
    stderr: "inherit",
    env: target.password ? { ...process.env, PGPASSWORD: target.password } : process.env,
  });
  const restoreCode = await restore.exited;
  if (restoreCode !== 0) {
    throw new Error(`pg_restore exited with status ${restoreCode}; pre-restore dump: ${safety}`);
  }
  console.log(`[restore] restored ${basename(source)}`);
  console.log(`[restore] previous database saved at ${safety}`);
}

const options = parseOptions(Bun.argv.slice(2));
if (!options.source) usage();
const originalSource = resolve(process.cwd(), options.source);
const database = configuredDatabase(options.database);
const provider = providerFor(database);
const temporaryDirectories = new Set<string>();

function cleanupTemporary(): void {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
  temporaryDirectories.clear();
}

async function materialize(path: string): Promise<string> {
  if (!isEncryptedBackup(path)) return path;
  const decrypted = await decryptBackupToTemporary(path);
  temporaryDirectories.add(dirname(decrypted));
  return decrypted;
}

function siblingArchives(backup: string): string[] {
  const plain = attachmentsArchiveFor(backup);
  return backup.toLowerCase().endsWith(".enc")
    ? [`${plain}.enc`, plain]
    : [plain, `${plain}.enc`];
}

if (!existsSync(originalSource)) {
  console.error(`[restore] backup not found at ${originalSource}`);
  process.exit(1);
}
if (statSync(originalSource).size === 0) {
  console.error(`[restore] backup is empty: ${originalSource}`);
  process.exit(1);
}
if (!options.force && !options.verifyOnly) {
  console.error("[restore] refusing to overwrite live data without --force");
  process.exit(1);
}
if (options.attachments && options.skipAttachments) {
  console.error("[restore] --attachments and --skip-attachments cannot be combined");
  process.exit(1);
}

let source: string;
try {
  source = await materialize(originalSource);
} catch (error) {
  console.error(`[restore] ${error instanceof Error ? error.message : String(error)}`);
  cleanupTemporary();
  process.exit(1);
}

let attachmentsArchive: string | null = null;
if (!options.skipAttachments) {
  if (options.attachments) {
    const explicit = resolve(process.cwd(), options.attachments);
    if (!existsSync(explicit)) {
      console.error(`[restore] attachment archive not found at ${explicit}`);
      cleanupTemporary();
      process.exit(1);
    }
    attachmentsArchive = explicit;
  } else {
    attachmentsArchive = siblingArchives(originalSource).find((candidate) => existsSync(candidate)) ?? null;
  }
}

if (attachmentsArchive) {
  try {
    attachmentsArchive = await materialize(attachmentsArchive);
  } catch (error) {
    console.error(`[restore] ${error instanceof Error ? error.message : String(error)}`);
    cleanupTemporary();
    process.exit(1);
  }
}

if (options.verifyOnly) {
  try {
    if (provider === "postgresql") {
      await validatePostgresBackup(source);
    } else {
      validateSqliteBackup(source, sqlitePath(database));
    }
    if (attachmentsArchive) {
      const result = verifyAttachmentsArchive(attachmentsArchive);
      console.log(`[verify] attachments ok (${result.fileCount} files, ${result.totalBytes} bytes)`);
    }
    console.log(`[verify] ok ${basename(originalSource)}`);
    cleanupTemporary();
    process.exit(0);
  } catch (error) {
    console.error(`[verify] failed: ${error instanceof Error ? error.message : String(error)}`);
    cleanupTemporary();
    process.exit(1);
  }
}

let preparedAttachments: PreparedAttachmentRestore | null = null;
if (attachmentsArchive) {
  const destination = (options.attachmentsDir ?? process.env.MAILBOX_ATTACHMENT_DIR)?.trim();
  if (!destination) {
    console.error(
      "[restore] an attachment archive was found; set MAILBOX_ATTACHMENT_DIR, " +
        "pass --attachments-dir <dir>, or use --skip-attachments",
    );
    cleanupTemporary();
    process.exit(1);
  }
  try {
    // Validate and stage the archive before touching the live database.
    preparedAttachments = prepareAttachmentsRestore(
      attachmentsArchive,
      resolve(process.cwd(), destination),
    );
  } catch (error) {
    console.error(
      `[restore] attachment archive rejected: ${error instanceof Error ? error.message : String(error)}`,
    );
    cleanupTemporary();
    process.exit(1);
  }
}

try {
  if (provider === "postgresql") {
    await restorePostgres(source, database);
  } else {
    restoreSqlite(source, database);
  }
} catch (error) {
  if (preparedAttachments) discardPreparedRestore(preparedAttachments);
  console.error(`[restore] failed: ${error instanceof Error ? error.message : String(error)}`);
  cleanupTemporary();
  process.exit(1);
}

if (preparedAttachments) {
  try {
    const safety = installAttachments(preparedAttachments);
    console.log(
      `[restore] restored ${preparedAttachments.fileCount} attachments (${preparedAttachments.totalBytes} bytes) to ${preparedAttachments.destination}`,
    );
    if (safety) console.log(`[restore] previous attachments saved at ${safety}`);
  } catch (error) {
    console.error(
      `[restore] database restored, but attachments could not be installed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exitCode = 1;
  } finally {
    discardPreparedRestore(preparedAttachments);
  }
}
cleanupTemporary();
