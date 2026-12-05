/**
 * Creates a consistent backup of the active database.
 *
 * SQLite uses VACUUM INTO; PostgreSQL uses pg_dump custom format.
 *
 * Usage:
 *   bun scripts/backup-db.ts
 *   bun scripts/backup-db.ts --database file:/data/moonlight.db --out backups
 *   bun scripts/backup-db.ts --database postgresql://user:pass@host/db --out backups
 *   bun scripts/backup-db.ts --attachments-dir /data/attachments
 *   bun scripts/backup-db.ts --encrypt --json
 *
 * DATABASE_URL is used when --database is omitted. A relative Prisma file URL
 * such as file:./dev.db is resolved against backend/prisma, matching Prisma.
 * When MAILBOX_ATTACHMENT_DIR is set (or --attachments-dir is passed), a
 * sibling -attachments.tar.gz with a hashed manifest is written too.
 * --encrypt requires BACKUP_ENCRYPTION_KEY; --json prints a machine-readable
 * result for the in-app scheduler.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { attachmentsArchiveFor, createAttachmentsArchive } from "./attachment-archive";
import { encryptBackupFile, requireBackupEncryptionKey } from "./backup-crypto";
import { loadBackendEnv } from "./load-env";
import { libpqTarget } from "./pg-url";

loadBackendEnv();

const root = resolve(import.meta.dir, "..");
const prismaDir = join(root, "backend", "prisma");

type Provider = "sqlite" | "postgresql";

type Options = {
  database?: string;
  out?: string;
  attachmentsDir?: string;
  skipAttachments: boolean;
  encrypt: boolean;
  json: boolean;
};

function usage(): never {
  console.error(
    "Usage: bun scripts/backup-db.ts [--database <path-or-url>] [--out <dir>] " +
      "[--attachments-dir <dir>] [--skip-attachments] [--encrypt] [--json]",
  );
  process.exit(1);
}

function parseOptions(argv: string[]): Options {
  const options: Options = { skipAttachments: false, encrypt: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") usage();
    if (arg === "--encrypt") {
      options.encrypt = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--skip-attachments") {
      options.skipAttachments = true;
      continue;
    }
    if (arg === "--attachments-dir") {
      options.attachmentsDir = argv[index + 1];
      if (!options.attachmentsDir) usage();
      index += 1;
      continue;
    }
    if (arg === "--database") {
      options.database = argv[index + 1];
      if (!options.database) usage();
      index += 1;
      continue;
    }
    if (arg === "--out") {
      options.out = argv[index + 1];
      if (!options.out) usage();
      index += 1;
      continue;
    }
    console.error(`[backup] unknown argument: ${arg}`);
    usage();
  }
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
  // file:///data/x and file:/data/x both name an absolute path.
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

function uniqueTarget(directory: string, extension: "db" | "dump"): string {
  const base = join(directory, `moonlight-${stamp()}`);
  let target = `${base}.${extension}`;
  for (let suffix = 1; existsSync(target); suffix += 1) {
    target = `${base}-${suffix}.${extension}`;
  }
  return target;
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

async function backupSqlite(database: string, target: string): Promise<void> {
  const source = sqlitePath(database);
  if (!existsSync(source)) throw new Error(`database not found at ${source}`);

  const db = new Database(source);
  try {
    // Fold the write-ahead log into the main file before taking a copy.
    db.run("PRAGMA wal_checkpoint(FULL)");
    db.run(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

async function backupPostgres(database: string, target: string): Promise<void> {
  const pgDump = binary("PG_DUMP", "pg_dump");
  const { url, schema, password } = libpqTarget(database);
  const args = [
    pgDump,
    "--format=custom",
    "--no-owner",
    "--no-privileges",
    "--no-password",
    `--file=${target}`,
  ];
  if (schema) args.push(`--schema=${schema}`);
  args.push(url);
  const proc = Bun.spawn({
    cmd: args,
    stdout: "inherit",
    stderr: "inherit",
    env: password ? { ...process.env, PGPASSWORD: password } : process.env,
  });
  const code = await proc.exited;
  if (code !== 0) {
    rmSync(target, { force: true });
    throw new Error(`pg_dump exited with status ${code}`);
  }
}

const options = parseOptions(Bun.argv.slice(2));
const database = configuredDatabase(options.database);
const provider = providerFor(database);
const outDir = options.out
  ? resolve(process.cwd(), options.out)
  : resolve(process.env.BACKUP_DIR?.trim() || join(root, "backups"));
const encryptionKey = options.encrypt ? requireBackupEncryptionKey() : null;

mkdirSync(outDir, { recursive: true, mode: 0o700 });
const target = uniqueTarget(outDir, provider === "postgresql" ? "dump" : "db");
const attachmentDirectory = options.skipAttachments
  ? null
  : (options.attachmentsDir ?? process.env.MAILBOX_ATTACHMENT_DIR)?.trim() || null;
let attachmentsArchive: string | null = null;
let finalTarget = target;
let finalAttachments: string | null = null;

function ownerOnly(path: string) {
  try {
    chmodSync(path, 0o600);
  } catch {
    /* non-POSIX filesystems may not support chmod */
  }
}

try {
  if (provider === "postgresql") {
    await backupPostgres(database, target);
  } else {
    await backupSqlite(database, target);
  }
  // Backups contain credentials and customer data; keep them owner-only.
  ownerOnly(target);
  if (attachmentDirectory) {
    const directory = resolve(process.cwd(), attachmentDirectory);
    if (!existsSync(directory) || !statSync(directory).isDirectory()) {
      throw new Error(`attachment directory not found at ${directory}`);
    }
    const archive = attachmentsArchiveFor(target);
    const result = createAttachmentsArchive(directory, archive);
    attachmentsArchive = result.archive;
    console.error(
      `[backup] attachments: ${result.archive} (${result.manifest.fileCount} files, ${result.manifest.totalBytes} bytes)`,
    );
  }
  if (encryptionKey) {
    finalTarget = `${target}.enc`;
    await encryptBackupFile(target, finalTarget, encryptionKey);
    rmSync(target, { force: true });
    ownerOnly(finalTarget);
    if (attachmentsArchive) {
      finalAttachments = `${attachmentsArchive}.enc`;
      await encryptBackupFile(attachmentsArchive, finalAttachments, encryptionKey);
      rmSync(attachmentsArchive, { force: true });
      ownerOnly(finalAttachments);
    }
  } else if (attachmentsArchive) {
    finalAttachments = attachmentsArchive;
  }
  if (options.json) {
    console.log(
      JSON.stringify({
        path: finalTarget,
        attachments: finalAttachments,
        encrypted: Boolean(encryptionKey),
        provider,
      }),
    );
  } else {
    console.log(finalTarget);
  }
} catch (error) {
  rmSync(target, { force: true });
  rmSync(finalTarget, { force: true });
  if (attachmentsArchive) rmSync(attachmentsArchive, { force: true });
  if (finalAttachments) rmSync(finalAttachments, { force: true });
  console.error(`[backup] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
