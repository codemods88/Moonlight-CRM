import { prisma, workspaceContext } from "../lib/prisma";

const DAY_MS = 86400000;

/**
 * Builds the SQLite SET expression for a date column. Kept pure so the SQL
 * shape can be regression-tested without a database.
 */
export function buildDateShiftAssignment(
  storage: "integer" | "text",
  column: string,
  days: number,
): string {
  return storage === "integer"
    ? `${column} = ${column} + ${days * DAY_MS}`
    : `${column} = datetime(${column}, '+${days} days')`;
}

function currentWorkspaceId(): string {
  const id = workspaceContext.getStore()?.workspaceId;
  if (!id) throw new Error("Date shifting must run inside a workspace context.");
  return id;
}

async function setting(key: string): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { workspaceId_key: { workspaceId: currentWorkspaceId(), key } } });
  return row?.value ?? null;
}

async function sqliteDateType(table: string, column: string): Promise<"integer" | "text" | "none"> {
  try {
    const rows = await prisma.$queryRawUnsafe<{ t: string }[]>(
      `SELECT typeof(${column}) AS t FROM ${table} WHERE ${column} IS NOT NULL LIMIT 1`,
    );
    const type = rows[0]?.t;
    if (type === "integer" || type === "real") return "integer";
    if (type === "text") return "text";
    return "none";
  } catch {
    return "none";
  }
}

/**
 * Shifts only untouched seeded demo records forward by whole calendar days.
 * User-created and user-modified records are never moved. The last applied
 * shift is recorded in the same transaction, making repeated calls idempotent.
 */
export async function shiftSeedDates(now = new Date()): Promise<{ days: number; changed: number }> {
  const pipelineCount = await prisma.pipeline.count().catch(() => 0);
  if (pipelineCount === 0) return { days: 0, changed: 0 };

  const lastShiftRaw = await setting("seed.lastShift");
  if (!lastShiftRaw) return { days: 0, changed: 0 };

  const lastShift = new Date(lastShiftRaw);
  if (Number.isNaN(lastShift.getTime())) return { days: 0, changed: 0 };

  const lastDay = Date.UTC(lastShift.getUTCFullYear(), lastShift.getUTCMonth(), lastShift.getUTCDate());
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.floor((today - lastDay) / DAY_MS);
  if (days < 1) return { days: 0, changed: 0 };

  const storage = await sqliteDateType("Contact", "lastActivityAt");
  if (storage === "none") return { days: 0, changed: 0 };
  const shift = (column: string) => buildDateShiftAssignment(storage, column, days);

  const statements: string[] = [
    `UPDATE Contact SET ${shift("lastActivityAt")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0 AND lastActivityAt IS NOT NULL`,
    `UPDATE Company SET ${shift("lastActivityAt")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0 AND lastActivityAt IS NOT NULL`,
    `UPDATE Deal SET ${shift("closeDate")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Deal SET ${shift("closedAt")} WHERE isSeed = 1 AND userModified = 0 AND closedAt IS NOT NULL`,
    `UPDATE Ticket SET ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Ticket SET ${shift("closedAt")} WHERE isSeed = 1 AND userModified = 0 AND closedAt IS NOT NULL`,
    `UPDATE Task SET ${shift("dueDate")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Task SET ${shift("completedAt")} WHERE isSeed = 1 AND userModified = 0 AND completedAt IS NOT NULL`,
    `UPDATE Activity SET ${shift("occurredAt")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Conversation SET ${shift("lastMessageAt")}, ${shift("createdAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Message SET ${shift("createdAt")} WHERE isSeed = 1`,
    `UPDATE Enrollment SET ${shift("enrolledAt")} WHERE isSeed = 1 AND userModified = 0`,
    `UPDATE Enrollment SET ${shift("lastActivityAt")} WHERE isSeed = 1 AND userModified = 0 AND lastActivityAt IS NOT NULL`,
    `UPDATE Import SET ${shift("createdAt")} WHERE isSeed = 1`,
    `UPDATE User SET ${shift("lastActiveAt")} WHERE isSeed = 1 AND lastActiveAt IS NOT NULL`,
  ];

  let changed = 0;
  await prisma.$transaction(async (tx) => {
    for (const statement of statements) {
      changed += await tx.$executeRawUnsafe(statement);
    }
    await tx.appSetting.upsert({
      where: { workspaceId_key: { workspaceId: currentWorkspaceId(), key: "seed.lastShift" } },
      create: { workspaceId: currentWorkspaceId(), key: "seed.lastShift", value: now.toISOString() },
      update: { value: now.toISOString() },
    });
  });

  return { days, changed };
}

/** Runs the shift at startup and then hourly without overlapping executions. */
export function scheduleDateShift(log: (message: string) => void = console.log) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await shiftSeedDates();
      if (result.days > 0) {
        log(`[seed] shifted demo dates by ${result.days} day(s) across ${result.changed} row(s)`);
      }
    } catch (error) {
      log(`[seed] date shift failed: ${error instanceof Error ? error.message : "unknown error"}`);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref?.();
  return timer;
}
