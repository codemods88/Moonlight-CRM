import { afterAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..", "..");
const tempDir = mkdtempSync(join(tmpdir(), "moonlight-backup-"));
const live = join(tempDir, "live.db");
const outDir = join(tempDir, "backups");

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function createLiveDatabase(): void {
  const db = new Database(live);
  try {
    db.exec(`
      CREATE TABLE "Workspace" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL);
      CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "Contact" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY);
    `);
    db.query('INSERT INTO "Workspace" ("id", "name") VALUES (?, ?)').run("workspace-1", "Original");
  } finally {
    db.close();
  }
}

function workspaceName(): string {
  const db = new Database(live, { readonly: true });
  try {
    return (db.query('SELECT "name" FROM "Workspace" WHERE "id" = ?').get("workspace-1") as {
      name: string;
    }).name;
  } finally {
    db.close();
  }
}

function runScript(script: string, args: string[]) {
  const proc = Bun.spawn({
    cmd: [process.execPath, script, ...args],
    cwd: root,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc;
}

async function runAndRead(script: string, args: string[]) {
  const proc = runScript(script, args);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

function backup(database = live): Promise<{ stdout: string; stderr: string; code: number }> {
  return runAndRead("scripts/backup-db.ts", ["--database", database, "--out", outDir]);
}

const pgDump = process.env.PG_DUMP || "pg_dump";
const pgRestore = process.env.PG_RESTORE || "pg_restore";
const pgUrl = process.env.TEST_POSTGRES_BACKUP_URL;

function commandWorks(command: string): boolean {
  try {
    return (
      Bun.spawnSync({
        cmd: [command, "--version"],
        stdout: "ignore",
        stderr: "ignore",
      }).exitCode === 0
    );
  } catch {
    return false;
  }
}

const postgresAvailable = Boolean(
  pgUrl && commandWorks(pgDump) && commandWorks(pgRestore),
);

describe("SQLite backup and restore", () => {
  it("backs up, restores and keeps a safety copy", async () => {
    createLiveDatabase();
    const result = await backup();
    expect(result.code).toBe(0);
    const backupPath = result.stdout.trim();
    expect(backupPath.endsWith(".db")).toBe(true);
    expect(existsSync(backupPath)).toBe(true);
    expect(statSync(backupPath).mode & 0o777).toBe(0o600);

    const before = new Database(live);
    before.query('UPDATE "Workspace" SET "name" = ? WHERE "id" = ?').run(
      "Mutated",
      "workspace-1",
    );
    before.close();
    expect(workspaceName()).toBe("Mutated");

    const restored = await runAndRead("scripts/restore-db.ts", [
      backupPath,
      "--database",
      live,
      "--force",
    ]);
    expect(restored.code).toBe(0);
    expect(workspaceName()).toBe("Original");

    const safety = readdirSync(tempDir).find(
      (name) => name.startsWith(`${basename(live)}.pre-restore-`) && name.endsWith(".db"),
    );
    expect(safety).toBeTruthy();
    expect(statSync(join(tempDir, safety!)).mode & 0o777).toBe(0o600);
    const safetyDb = new Database(join(tempDir, safety!), { readonly: true });
    try {
      expect(
        (safetyDb.query('SELECT "name" FROM "Workspace" WHERE "id" = ?').get("workspace-1") as {
          name: string;
        }).name,
      ).toBe("Mutated");
    } finally {
      safetyDb.close();
    }
  });

  it("refuses to overwrite live data without --force", async () => {
    const created = await backup();
    expect(created.code).toBe(0);
    const result = await runAndRead("scripts/restore-db.ts", [
      created.stdout.trim(),
      "--database",
      live,
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("without --force");
    expect(workspaceName()).toBe("Original");
  });

  it("accepts absolute file: URLs for backup and restore", async () => {
    const result = await backup(`file:${live}`);
    expect(result.code).toBe(0);
    const backupPath = result.stdout.trim();
    expect(existsSync(backupPath)).toBe(true);

    const db = new Database(live);
    db.query('UPDATE "Workspace" SET "name" = ? WHERE "id" = ?').run("Mutated", "workspace-1");
    db.close();

    const restored = await runAndRead("scripts/restore-db.ts", [
      backupPath,
      "--database",
      `file:${live}`,
      "--force",
    ]);
    expect(restored.code).toBe(0);
    expect(workspaceName()).toBe("Original");
  });

  it("refuses a missing backup", async () => {
    const result = await runAndRead("scripts/restore-db.ts", [
      join(tempDir, "missing.db"),
      "--database",
      live,
      "--force",
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("backup not found");
  });

  it("refuses a malformed backup without changing the live database", async () => {
    const malformed = join(tempDir, "malformed.db");
    writeFileSync(malformed, "not a SQLite database".repeat(100));
    const result = await runAndRead("scripts/restore-db.ts", [
      malformed,
      "--database",
      live,
      "--force",
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("failed");
    expect(workspaceName()).toBe("Original");
  });
});

describe.skipIf(!postgresAvailable)("PostgreSQL backup and restore", () => {
  it("round trips a custom-format dump", async () => {
    const result = await runAndRead("scripts/backup-db.ts", [
      "--database",
      pgUrl!,
      "--out",
      outDir,
    ]);
    expect(result.code).toBe(0);
    const backupPath = result.stdout.trim();
    expect(backupPath.endsWith(".dump")).toBe(true);
    expect(existsSync(backupPath)).toBe(true);

    const restored = await runAndRead("scripts/restore-db.ts", [
      backupPath,
      "--database",
      pgUrl!,
      "--force",
    ]);
    expect(restored.code).toBe(0);
  });
});
