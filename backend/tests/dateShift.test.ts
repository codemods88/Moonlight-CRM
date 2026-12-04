import { afterAll, describe, expect, it } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { buildDateShiftAssignment } from "../src/services/dateShift";
import { getTestServer } from "./helpers";

const DAY_MS = 86400000;
const repo = join(import.meta.dir, "..");
const tempDir = mkdtempSync(join(tmpdir(), "moonlight-dateshift-"));
const dbPath = join(tempDir, "shift.db");
const scriptPath = join(repo, ".tmp-date-shift-check.ts");
const isPostgres = process.env.DATABASE_PROVIDER === "postgresql";
if (!isPostgres) {
  const seededServer = await getTestServer();
  copyFileSync(seededServer.dbPath, dbPath);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${seededServer.dbPath}${suffix}`)) copyFileSync(`${seededServer.dbPath}${suffix}`, `${dbPath}${suffix}`);
  }
}

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(scriptPath, { force: true });
});

describe.skipIf(isPostgres)("date shift SQL", () => {
  it("builds valid assignments for integer and text timestamps", () => {
    expect(buildDateShiftAssignment("integer", "createdAt", 3)).toBe(
      `createdAt = createdAt + ${3 * DAY_MS}`,
    );
    expect(buildDateShiftAssignment("text", "createdAt", 3)).toBe(
      "createdAt = datetime(createdAt, '+3 days')",
    );
    expect(buildDateShiftAssignment("integer", "createdAt", 1)).not.toContain("SET createdAt +");
  });

  it("executes the text branch against SQLite", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE demo (d TEXT)");
    db.run("INSERT INTO demo (d) VALUES ('2026-12-01 10:00:00')");
    db.run(`UPDATE demo SET ${buildDateShiftAssignment("text", "d", 3)}`);
    const row = db.query("SELECT d FROM demo").get() as { d: string };
    expect(row.d).toBe("2026-12-04 10:00:00");
    db.close();
  });

  it("shifts seeded rows once and leaves modified rows untouched", async () => {
    writeFileSync(
      scriptPath,
      `
import { prisma, prismaUnscoped, runWithWorkspace } from "./src/lib/prisma";
import { shiftSeedDates } from "./src/services/dateShift";

const now = new Date("2026-12-04T12:00:00.000Z");
const lastShift = new Date("2026-12-01T12:00:00.000Z");
const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
await runWithWorkspace(workspace.id, async () => {
const seeded = await prisma.contact.findFirst({
  where: { isSeed: true, userModified: false, lastActivityAt: { not: null } },
  select: { id: true, lastActivityAt: true, createdAt: true },
});
const modified = await prisma.contact.findFirst({
  where: { isSeed: true, userModified: false, lastActivityAt: { not: null }, id: { not: seeded?.id } },
  select: { id: true, lastActivityAt: true },
});
if (!seeded || !modified) throw new Error("seed contacts missing");
await prisma.contact.update({ where: { id: modified.id }, data: { userModified: true } });
await prisma.appSetting.update({ where: { workspaceId_key: { workspaceId: workspace.id, key: "seed.lastShift" } }, data: { value: lastShift.toISOString() } });

const first = await shiftSeedDates(now);
const seededAfter = await prisma.contact.findUnique({ where: { id: seeded.id }, select: { lastActivityAt: true, createdAt: true } });
const modifiedAfter = await prisma.contact.findUnique({ where: { id: modified.id }, select: { lastActivityAt: true } });
const second = await shiftSeedDates(now);
const seededAfterSecond = await prisma.contact.findUnique({ where: { id: seeded.id }, select: { lastActivityAt: true } });

console.log("RESULT" + JSON.stringify({
  first,
  second,
  before: seeded.lastActivityAt?.getTime(),
  after: seededAfter?.lastActivityAt?.getTime(),
  beforeCreated: seeded.createdAt.getTime(),
  afterCreated: seededAfter?.createdAt.getTime(),
  modifiedBefore: modified.lastActivityAt?.getTime(),
  modifiedAfter: modifiedAfter?.lastActivityAt?.getTime(),
  afterSecond: seededAfterSecond?.lastActivityAt?.getTime(),
}));
});
await prisma.$disconnect();
`,
    );

    const child = Bun.spawnSync({
      cmd: [process.execPath, scriptPath],
      cwd: repo,
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = child.stdout.toString() + child.stderr.toString();
    expect(child.exitCode, output).toBe(0);
    const line = output.split("\n").find((item) => item.startsWith("RESULT"));
    expect(line).toBeTruthy();
    const result = JSON.parse(line!.slice("RESULT".length)) as {
      first: { days: number; changed: number };
      second: { days: number; changed: number };
      before: number;
      after: number;
      beforeCreated: number;
      afterCreated: number;
      modifiedBefore: number;
      modifiedAfter: number;
      afterSecond: number;
    };

    expect(result.first.days).toBe(3);
    expect(result.first.changed).toBeGreaterThan(0);
    expect(result.after - result.before).toBe(3 * DAY_MS);
    expect(result.afterCreated - result.beforeCreated).toBe(3 * DAY_MS);
    expect(result.modifiedAfter).toBe(result.modifiedBefore);
    expect(result.second).toEqual({ days: 0, changed: 0 });
    expect(result.afterSecond).toBe(result.after);
  }, 30000);
});
