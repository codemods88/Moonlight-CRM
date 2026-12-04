/**
 * Upgrades a SQLite database created with the pre-rewrite migration history.
 *
 * The old migrations were replaced by a new baseline, so Prisma would try to
 * create tables that already exist. This bridge applies the frozen schema
 * difference, assigns the existing single-tenant data to one workspace, and
 * then records the rewritten migrations as applied before normal deploys run.
 *
 * The database is backed up before any change. If the bridge or the migration
 * recording fails, the backup is restored in place.
 */
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadBackendEnv } from "./load-env";

const ROOT = resolve(import.meta.dir, "..");
const SCHEMA = join(ROOT, "backend/prisma/schema.prisma");
const UPGRADE_SQL = join(ROOT, "backend/prisma/legacy/upgrade.sql");
const CONTACT_FTS_SQL = join(ROOT, "backend/prisma/migrations/20261204170000_contact_fts/migration.sql");

/** The history that was removed when the SQLite baseline was rewritten. */
const LEGACY_MIGRATIONS = new Set([
  "20261203042723_init",
  "20261203043336_primary_company",
  "20261204120000_followup_hardening",
]);

/** The replacement migrations that the bridge has already applied. */
const REWRITTEN_MIGRATIONS = [
  "20261204150000_init",
  "20261204160000_workspace_features",
  "20261204170000_contact_fts",
  "20261204180000_team_scoping",
];

type AppliedMigration = { migration_name: string; finished_at: string | null };

export type UpgradeResult = {
  upgraded: boolean;
  backupPath?: string;
};

function sqlitePathFromUrl(databaseUrl: string): string {
  if (!databaseUrl.startsWith("file:")) {
    throw new Error("The SQLite history upgrade requires a file: DATABASE_URL.");
  }
  const raw = databaseUrl.slice("file:".length).split("?")[0];
  if (!raw) throw new Error("DATABASE_URL does not name a SQLite database.");
  if (raw.startsWith("//")) return fileURLToPath(new URL(databaseUrl));
  if (raw.startsWith("/")) return raw;
  // Prisma resolves a relative SQLite URL against the schema directory.
  return resolve(dirname(SCHEMA), raw);
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function appliedMigrations(db: Database): AppliedMigration[] {
  const exists = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'")
    .get() as { name: string } | null;
  if (!exists) return [];
  return db
    .query('SELECT migration_name, finished_at FROM "_prisma_migrations"')
    .all() as AppliedMigration[];
}

function assignExistingDataToWorkspace(db: Database): string {
  const now = new Date().toISOString();
  let workspace = db.query('SELECT id FROM "Workspace" LIMIT 1').get() as { id: string } | null;
  if (!workspace) {
    const id = randomUUID();
    db.query(
      'INSERT INTO "Workspace" ("id", "name", "slug", "teamScoping", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, "Migrated workspace", "migrated-workspace", 0, now, now);
    workspace = { id };
  }

  const tables = db
    .query(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'",
    )
    .all() as { name: string; sql: string | null }[];
  for (const table of tables) {
    // FTS5 tables expose columns through PRAGMA, but normal UPDATE statements
    // are not valid. They are populated by the contact_fts migration below.
    if (/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(table.sql ?? "")) continue;
    const name = quoteIdentifier(table.name);
    const columns = db.query(`PRAGMA table_info(${name})`).all() as { name: string }[];
    if (!columns.some((column) => column.name === "workspaceId")) continue;
    db.query(`UPDATE ${name} SET "workspaceId" = ? WHERE "workspaceId" IS NULL`).run(workspace.id);
  }

  // The old app used admins, while the multi-tenant app expects a Super Admin
  // to manage workspace membership. Preserve access by promoting one admin.
  const superAdmin = db.query('SELECT id FROM "User" WHERE "role" = ? LIMIT 1').get("super_admin") as {
    id: string;
  } | null;
  if (!superAdmin) {
    const successor =
      (db
        .query('SELECT id FROM "User" WHERE "role" = ? ORDER BY "createdAt" ASC LIMIT 1')
        .get("admin") as { id: string } | null) ??
      (db.query('SELECT id FROM "User" ORDER BY "createdAt" ASC LIMIT 1').get() as { id: string } | null);
    if (successor) {
      db.query('UPDATE "User" SET "role" = ? WHERE "id" = ?').run("super_admin", successor.id);
    }
  }

  return workspace.id;
}

function restoreBackup(dbPath: string, backupPath: string): void {
  for (const suffix of ["-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
  copyFileSync(backupPath, dbPath);
}

async function runPrisma(args: string[], dbPath: string): Promise<void> {
  const proc = Bun.spawn([process.execPath, join(ROOT, "scripts/prisma-cli.ts"), ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: `file:${dbPath}`,
      DATABASE_PROVIDER: "sqlite",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`prisma ${args.join(" ")} failed (${exitCode}):\n${stdout}${stderr}`);
  }
}

/**
 * Runs the bridge when the database still has the pre-rewrite migration
 * history. A current or brand-new database is left alone for `migrate deploy`.
 */
export async function upgradeLegacySqlite(options: { databaseUrl?: string } = {}): Promise<UpgradeResult> {
  loadBackendEnv();
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for the SQLite history upgrade.");

  const dbPath = sqlitePathFromUrl(databaseUrl);
  if (!existsSync(dbPath)) return { upgraded: false };

  const db = new Database(dbPath, { create: false });
  let closed = false;
  const close = () => {
    if (!closed) {
      db.close();
      closed = true;
    }
  };

  try {
    const applied = appliedMigrations(db);
    const legacy = applied.filter((migration) => LEGACY_MIGRATIONS.has(migration.migration_name));
    if (legacy.length === 0) return { upgraded: false };

    const unfinished = legacy.find((migration) => migration.finished_at === null);
    if (unfinished) {
      throw new Error(`Legacy migration ${unfinished.migration_name} did not finish. Repair it before upgrading.`);
    }
    if (applied.some((migration) => migration.migration_name === REWRITTEN_MIGRATIONS[0])) {
      return { upgraded: false };
    }
    const userTable = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'User'")
      .get() as { name: string } | null;
    if (!userTable) throw new Error("The legacy migration history is present but the User table is missing.");
    const workspaceTable = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'Workspace'")
      .get() as { name: string } | null;
    if (workspaceTable) {
      throw new Error(
        "This database has a Workspace table but no rewritten migration history. Restore a backup or baseline it manually.",
      );
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = join(dirname(dbPath), `${basename(dbPath)}.pre-rewrite-${stamp}.bak`);
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);

    try {
      db.exec(readFileSync(UPGRADE_SQL, "utf8"));
      assignExistingDataToWorkspace(db);
      db.exec(readFileSync(CONTACT_FTS_SQL, "utf8"));
      const foreignKeyProblems = db.query("PRAGMA foreign_key_check").all();
      if (foreignKeyProblems.length > 0) {
        throw new Error(`The upgraded database has ${foreignKeyProblems.length} foreign-key violation(s).`);
      }
      close();

      for (const migration of REWRITTEN_MIGRATIONS) {
        await runPrisma(
          ["migrate", "resolve", "--applied", migration, "--schema", "backend/prisma/schema.prisma"],
          dbPath,
        );
      }
    } catch (error) {
      close();
      restoreBackup(dbPath, backupPath);
      throw new Error(
        `The SQLite history upgrade failed and the database was restored from ${backupPath}. ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }

    return { upgraded: true, backupPath };
  } finally {
    close();
  }
}
