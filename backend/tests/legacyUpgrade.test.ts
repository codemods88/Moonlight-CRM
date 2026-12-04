import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "bun:test";

const root = join(import.meta.dir, "..", "..");
const tempDir = mkdtempSync(join(tmpdir(), "moonlight-legacy-upgrade-"));
const dbPath = join(tempDir, "legacy.db");
const failureDir = mkdtempSync(join(tmpdir(), "moonlight-legacy-failure-"));
const failureDbPath = join(failureDir, "legacy.db");
const fixtureDir = join(import.meta.dir, "fixtures", "legacy-migrations");

const LEGACY_MIGRATIONS = [
  ["20261203042723_init", "b7348c24efa99f4b3ba2139d5d236879977333b96e7b805abde038667f1e2c92"],
  ["20261203043336_primary_company", "5b7ad9920e0e3b920a17b95bfe081c39d32abc07b6aee0d552f90d8fa76bca8f"],
  ["20261204120000_followup_hardening", "a9484923fd8fded9d3fbc59c6e3a12e5d9dc7a89f3e5f5a216bbdae040e75f6b"],
] as const;

const REWRITTEN_MIGRATIONS = [
  "20261204150000_init",
  "20261204160000_workspace_features",
  "20261204170000_contact_fts",
  "20261204180000_team_scoping",
];

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(failureDir, { recursive: true, force: true });
});

function createLegacyDatabase(path = dbPath, beforeClose?: (db: Database) => void): void {
  const db = new Database(path);
  for (const [name] of LEGACY_MIGRATIONS) {
    db.exec(readFileSync(join(fixtureDir, name, "migration.sql"), "utf8"));
  }
  db.exec(`
    CREATE TABLE "_prisma_migrations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "checksum" TEXT NOT NULL,
      "finished_at" DATETIME,
      "migration_name" TEXT NOT NULL,
      "logs" TEXT,
      "rolled_back_at" DATETIME,
      "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
      "applied_steps_count" INTEGER UNSIGNED NOT NULL DEFAULT 0
    );
  `);
  for (const [name, checksum] of LEGACY_MIGRATIONS) {
    db.query(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
       VALUES (?, ?, ?, ?, 1)`,
    ).run(crypto.randomUUID(), checksum, "2026-12-04T12:00:00.000Z", name);
  }

  const now = "2026-12-04T12:00:00.000Z";
  db.query(
    `INSERT INTO "User" ("id", "name", "email", "role", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("legacy-user", "Legacy Owner", "owner@legacy.test", "admin", now, now);
  db.query(
    `INSERT INTO "Team" ("id", "name", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?)`,
  ).run("legacy-team", "Legacy Team", now, now);
  db.query(
    `INSERT INTO "Company" ("id", "name", "domain", "industry", "city", "ownerId", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run("legacy-company", "Legacy Co", "legacy.test", "Solar", "Austin", "legacy-user", now, now);
  db.query(
    `INSERT INTO "Contact" ("id", "firstName", "lastName", "email", "city", "lifecycleStage", "leadStatus", "ownerId", "companyId", "createdAt", "updatedAt")
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "legacy-contact",
    "Legacy",
    "Contact",
    "contact@legacy.test",
    "Austin",
    "lead",
    "new",
    "legacy-user",
    "legacy-company",
    now,
    now,
  );
  beforeClose?.(db);
  db.close();
}

async function deploy(path = dbPath): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, "scripts/deploy-sqlite.ts"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: `file:${path}`, DATABASE_PROVIDER: "sqlite" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

const isPostgres = process.env.DATABASE_PROVIDER === "postgresql";

describe.skipIf(isPostgres)("legacy SQLite migration history", () => {
  it("upgrades an old database in place instead of recreating its tables", async () => {
    createLegacyDatabase();

    const first = await deploy();
    expect(first.stderr).not.toContain("already exists");
    expect(first.exitCode, `${first.stdout}\n${first.stderr}`).toBe(0);
    expect(first.stdout).toContain("upgraded the legacy SQLite migration history");

    const db = new Database(dbPath, { readonly: true });
    const workspaces = db.query('SELECT id, name, slug, "teamScoping" FROM "Workspace"').all() as {
      id: string;
      name: string;
      slug: string;
      teamScoping: number;
    }[];
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0].name).toBe("Migrated workspace");
    expect(workspaces[0].teamScoping).toBe(0);

    const user = db.query('SELECT "workspaceId", "role", "name" FROM "User" WHERE "id" = ?').get("legacy-user") as {
      workspaceId: string;
      role: string;
      name: string;
    };
    expect(user).toEqual({ workspaceId: workspaces[0].id, role: "super_admin", name: "Legacy Owner" });

    const company = db
      .query('SELECT "workspaceId", "name" FROM "Company" WHERE "id" = ?')
      .get("legacy-company") as { workspaceId: string; name: string };
    expect(company).toEqual({ workspaceId: workspaces[0].id, name: "Legacy Co" });

    const contact = db
      .query('SELECT "workspaceId", "firstName", "email" FROM "Contact" WHERE "id" = ?')
      .get("legacy-contact") as { workspaceId: string; firstName: string; email: string };
    expect(contact).toEqual({ workspaceId: workspaces[0].id, firstName: "Legacy", email: "contact@legacy.test" });

    const searchable = db
      .query('SELECT "contactId" FROM "ContactFts" WHERE "ContactFts" MATCH ?')
      .all("Legacy") as { contactId: string }[];
    expect(searchable.map((row) => row.contactId)).toContain("legacy-contact");

    const migrations = db
      .query('SELECT "migration_name", "finished_at" FROM "_prisma_migrations"')
      .all() as { migration_name: string; finished_at: string | null }[];
    for (const name of REWRITTEN_MIGRATIONS) {
      expect(migrations.find((row) => row.migration_name === name)?.finished_at).not.toBeNull();
    }
    db.close();

    expect(readdirSync(tempDir).some((name) => name.includes(".pre-rewrite-") && name.endsWith(".bak"))).toBe(true);

    const second = await deploy();
    expect(second.exitCode, `${second.stdout}\n${second.stderr}`).toBe(0);
    expect(second.stdout).not.toContain("Applying migration");

    const after = new Database(dbPath, { readonly: true });
    expect(after.query('SELECT COUNT(*) AS count FROM "Workspace"').get()).toEqual({ count: 1 });
    expect(after.query('SELECT COUNT(*) AS count FROM "Contact"').get()).toEqual({ count: 1 });
    after.close();
  });

  it("restores the old database when the bridge cannot complete", async () => {
    createLegacyDatabase(failureDbPath, (db) => {
      // A conflicting table makes the frozen bridge fail after it creates the
      // workspace tables, exercising the restore path.
      db.exec('CREATE TABLE "CustomField" ("id" TEXT PRIMARY KEY NOT NULL)');
    });

    const result = await deploy(failureDbPath);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("restored");

    const db = new Database(failureDbPath, { readonly: true });
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 'Workspace'").get()).toBeNull();
    expect(db.query('SELECT "firstName" FROM "Contact" WHERE "id" = ?').get("legacy-contact")).toEqual({
      firstName: "Legacy",
    });
    const migrations = db
      .query('SELECT "migration_name" FROM "_prisma_migrations"')
      .all() as { migration_name: string }[];
    expect(migrations.map((row) => row.migration_name)).not.toContain(REWRITTEN_MIGRATIONS[0]);
    db.close();

    expect(readdirSync(failureDir).some((name) => name.includes(".pre-rewrite-") && name.endsWith(".bak"))).toBe(true);
  });
});
