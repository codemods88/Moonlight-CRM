import { afterAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..", "..");
const tempDir = mkdtempSync(join(tmpdir(), "moonlight-attachment-backup-"));
const live = join(tempDir, "live.db");
const outDir = join(tempDir, "backups");
const sourceAttachments = join(tempDir, "attachments");
const restoredAttachments = join(tempDir, "restored-attachments");

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function env(): Record<string, string> {
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) copy[key] = value;
  }
  delete copy.MAILBOX_ATTACHMENT_DIR;
  return copy;
}

function createLiveDatabase(): void {
  const db = new Database(live);
  try {
    db.exec(`
      CREATE TABLE "Workspace" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL);
      CREATE TABLE "User" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "Contact" ("id" TEXT PRIMARY KEY);
      CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY);
    `);
    db.query('INSERT INTO "Workspace" ("id", "name") VALUES (?, ?)').run(
      "workspace-1",
      "Original".padEnd(4096, "."),
    );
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

function mutateWorkspace(): void {
  const db = new Database(live);
  try {
    db.query('UPDATE "Workspace" SET "name" = ? WHERE "id" = ?').run("Mutated", "workspace-1");
  } finally {
    db.close();
  }
}

function runScript(script: string, args: string[]) {
  return Bun.spawn({
    cmd: [process.execPath, script, ...args],
    cwd: root,
    env: env(),
    stdout: "pipe",
    stderr: "pipe",
  });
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

type Manifest = {
  version: number;
  fileCount: number;
  totalBytes: number;
  entries: { path: string; size: number; sha256: string }[];
};

function manifestOf(archive: string): Manifest {
  const result = Bun.spawnSync({
    cmd: ["tar", "-xOzf", archive, "./manifest.json"],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(Buffer.from(result.stderr).toString("utf8"));
  return JSON.parse(Buffer.from(result.stdout).toString("utf8")) as Manifest;
}

function tar(args: string[]): void {
  const result = Bun.spawnSync({ cmd: ["tar", ...args], stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(Buffer.from(result.stderr).toString("utf8"));
}

describe("attachment backup and restore", () => {
  it("round trips attachment files with a verified manifest", async () => {
    createLiveDatabase();
    mkdirSync(join(sourceAttachments, "ab"), { recursive: true });
    mkdirSync(join(sourceAttachments, "cd"), { recursive: true });
    const first = Buffer.from("first attachment bytes");
    const second = Buffer.from("second attachment bytes");
    writeFileSync(join(sourceAttachments, "ab", "a".repeat(64)), first, { mode: 0o600 });
    writeFileSync(join(sourceAttachments, "cd", "b".repeat(64)), second, { mode: 0o600 });

    const backup = await runAndRead("scripts/backup-db.ts", [
      "--database",
      live,
      "--out",
      outDir,
      "--attachments-dir",
      sourceAttachments,
    ]);
    expect(backup.code).toBe(0);
    const databaseBackup = backup.stdout.trim();
    expect(databaseBackup.endsWith(".db")).toBe(true);
    const archive = `${databaseBackup.slice(0, -3)}-attachments.tar.gz`;
    expect(existsSync(archive)).toBe(true);
    expect(statSync(archive).mode & 0o777).toBe(0o600);

    const manifest = manifestOf(archive);
    expect(manifest.version).toBe(1);
    expect(manifest.fileCount).toBe(2);
    expect(manifest.totalBytes).toBe(first.length + second.length);
    expect(manifest.entries.map((entry) => entry.path).sort()).toEqual([
      `ab/${"a".repeat(64)}`,
      `cd/${"b".repeat(64)}`,
    ]);
    expect(manifest.entries.find((entry) => entry.size === first.length)?.sha256).toBe(
      createHash("sha256").update(first).digest("hex"),
    );

    // Remove the source and mutate the database; restore must bring both back.
    rmSync(sourceAttachments, { recursive: true, force: true });
    mutateWorkspace();
    const restore = await runAndRead("scripts/restore-db.ts", [
      databaseBackup,
      "--database",
      live,
      "--attachments",
      archive,
      "--attachments-dir",
      restoredAttachments,
      "--force",
    ]);
    expect(restore.code).toBe(0);
    expect(restore.stdout).toContain("restored 2 attachments");
    expect(workspaceName()).toBe("Original".padEnd(4096, "."));
    expect(readFileSync(join(restoredAttachments, "ab", "a".repeat(64)))).toEqual(first);
    expect(readFileSync(join(restoredAttachments, "cd", "b".repeat(64)))).toEqual(second);
    expect(statSync(join(restoredAttachments, "ab", "a".repeat(64))).mode & 0o777).toBe(0o600);
    expect(statSync(restoredAttachments).mode & 0o777).toBe(0o700);
  }, 30_000);

  it("auto-discovers the sibling archive and keeps a pre-restore attachment copy", async () => {
    const backup = await runAndRead("scripts/backup-db.ts", [
      "--database",
      live,
      "--out",
      outDir,
      "--attachments-dir",
      restoredAttachments,
    ]);
    expect(backup.code).toBe(0);
    const databaseBackup = backup.stdout.trim();
    const archive = `${databaseBackup.slice(0, -3)}-attachments.tar.gz`;
    expect(existsSync(archive)).toBe(true);

    writeFileSync(join(restoredAttachments, "ab", "a".repeat(64)), "changed");
    const restore = await runAndRead("scripts/restore-db.ts", [
      databaseBackup,
      "--database",
      live,
      "--attachments-dir",
      restoredAttachments,
      "--force",
    ]);
    expect(restore.code).toBe(0);
    expect(restore.stdout).toContain("previous attachments saved at");
    expect(readFileSync(join(restoredAttachments, "ab", "a".repeat(64))).toString()).toBe(
      "first attachment bytes",
    );
    const safety = readdirSync(tempDir).find((name) => name.includes("restored-attachments.pre-restore-"));
    expect(safety).toBeTruthy();
  }, 30_000);

  it("rejects path traversal before restoring the database", async () => {
    const created = await runAndRead("scripts/backup-db.ts", [
      "--database",
      live,
      "--out",
      outDir,
      "--skip-attachments",
    ]);
    expect(created.code).toBe(0);
    const databaseBackup = created.stdout.trim();
    mutateWorkspace();

    const stage = join(tempDir, "traversal-stage");
    mkdirSync(stage, { recursive: true });
    writeFileSync(join(stage, "escape.txt"), "escape");
    writeFileSync(
      join(stage, "manifest.json"),
      JSON.stringify({ version: 1, createdAt: new Date().toISOString(), fileCount: 0, totalBytes: 0, entries: [] }),
    );
    const malicious = join(tempDir, "malicious.tar.gz");
    tar([
      "--transform=s|^escape.txt$|../escape.txt|",
      "-czf",
      malicious,
      "-C",
      stage,
      "manifest.json",
      "escape.txt",
    ]);

    const restore = await runAndRead("scripts/restore-db.ts", [
      databaseBackup,
      "--database",
      live,
      "--attachments",
      malicious,
      "--attachments-dir",
      join(tempDir, "traversal-target"),
      "--force",
    ]);
    expect(restore.code).toBe(1);
    expect(restore.stderr).toContain("unsafe path");
    expect(workspaceName()).toBe("Mutated");
    expect(existsSync(join(tempDir, "escape.txt"))).toBe(false);
  }, 30_000);

  it("rejects a manifest checksum mismatch", async () => {
    const created = await runAndRead("scripts/backup-db.ts", [
      "--database",
      live,
      "--out",
      outDir,
      "--attachments-dir",
      restoredAttachments,
    ]);
    expect(created.code).toBe(0);
    const databaseBackup = created.stdout.trim();
    const archive = `${databaseBackup.slice(0, -3)}-attachments.tar.gz`;
    const stage = join(tempDir, "tamper-stage");
    mkdirSync(stage, { recursive: true });
    tar(["-xzf", archive, "-C", stage]);
    writeFileSync(join(stage, "attachments", "ab", "a".repeat(64)), "tampered");
    const tampered = join(tempDir, "tampered.tar.gz");
    tar(["-czf", tampered, "-C", stage, "."]);

    const restore = await runAndRead("scripts/restore-db.ts", [
      databaseBackup,
      "--database",
      live,
      "--attachments",
      tampered,
      "--attachments-dir",
      join(tempDir, "tamper-target"),
      "--force",
    ]);
    expect(restore.code).toBe(1);
    expect(restore.stderr).toContain("checksum mismatch");
    expect(existsSync(join(tempDir, "tamper-target"))).toBe(false);
  }, 30_000);

  it("rejects a symlink inside the archive before restoring", async () => {
    const created = await runAndRead("scripts/backup-db.ts", [
      "--database",
      live,
      "--out",
      outDir,
      "--skip-attachments",
    ]);
    expect(created.code).toBe(0);
    const databaseBackup = created.stdout.trim();

    const stage = join(tempDir, "symlink-stage");
    mkdirSync(join(stage, "attachments"), { recursive: true });
    writeFileSync(join(stage, "manifest.json"), "{}");
    symlinkSync("/etc/passwd", join(stage, "attachments", "link"));
    const malicious = join(tempDir, "symlink.tar.gz");
    tar(["-czf", malicious, "-C", stage, "."]);

    const restore = await runAndRead("scripts/restore-db.ts", [
      databaseBackup,
      "--database",
      live,
      "--attachments",
      malicious,
      "--attachments-dir",
      join(tempDir, "symlink-target"),
      "--force",
    ]);
    expect(restore.code).toBe(1);
    expect(restore.stderr).toContain("link or special file");
    expect(existsSync(join(tempDir, "symlink-target", "link"))).toBe(false);
  }, 30_000);
});
