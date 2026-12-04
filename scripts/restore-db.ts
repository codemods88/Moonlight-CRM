/**
 * Restores a backup produced by `bun run db:backup`.
 *
 * SQLite backups are validated with PRAGMA integrity_check and required tables.
 * PostgreSQL backups are validated with pg_restore --list. Both paths require
 * --force and keep a pre-restore copy/dump before replacing live data.
 *
 * Usage:
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.dump --database postgresql://... --force
 *   bun scripts/restore-db.ts backups/moonlight-<stamp>.db --database file:/data/moonlight.db --force
 */
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { loadBackendEnv } from "./load-env";

loadBackendEnv();

const root = resolve(import.meta.dir, "..");
const prismaDir = join(root, "backend", "prisma");

type Provider = "sqlite" | "postgresql";

type Options = {
  source?: string;
  database?: string;
  force: boolean;
};

function usage(): never {
  console.error(
    "Usage: bun scripts/restore-db.ts <backup-file> [--database <path-or-url>] --force",
  );
  process.exit(1);
}

function parseOptions(argv: string[]): Options {
  const options: Options = { force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") usage();
    if (arg === "--force") {
      options.force = true;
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

async function restorePostgres(source: string, database: string): Promise<void> {
  const pgDump = binary("PG_DUMP", "pg_dump");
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

  // Snapshot the current database before pg_restore --clean removes objects.
  const safety = join(
    dirname(source),
    `${basename(source, ".dump")}.pre-restore-${stamp()}.dump`,
  );
  const snapshot = Bun.spawn({
    cmd: [
      pgDump,
      "--format=custom",
      "--no-owner",
      "--no-privileges",
      "--no-password",
      `--file=${safety}`,
      database,
    ],
    stdout: "inherit",
    stderr: "inherit",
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

  const restore = Bun.spawn({
    cmd: [
      pgRestore,
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-privileges",
      "--no-password",
      `--dbname=${database}`,
      source,
    ],
    stdout: "inherit",
    stderr: "inherit",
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
const source = resolve(process.cwd(), options.source);
const database = configuredDatabase(options.database);
const provider = providerFor(database);

if (!existsSync(source)) {
  console.error(`[restore] backup not found at ${source}`);
  process.exit(1);
}
if (statSync(source).size === 0) {
  console.error(`[restore] backup is empty: ${source}`);
  process.exit(1);
}
if (!options.force) {
  console.error("[restore] refusing to overwrite live data without --force");
  process.exit(1);
}

try {
  if (provider === "postgresql") {
    await restorePostgres(source, database);
  } else {
    restoreSqlite(source, database);
  }
} catch (error) {
  console.error(`[restore] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
