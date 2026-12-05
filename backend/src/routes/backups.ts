import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../lib/http";
import { handleRouteError, HttpError, jsonError, requireSuperAdmin } from "../lib/http";
import { appendAuditEntry } from "../services/auditChain";
import { prismaUnscoped } from "../lib/prisma";
import {
  backupDirectory,
  backupOverview,
  canManageInstanceBackups,
  deleteStoredBackup,
  encryptionKeyError,
  getBackupPolicy,
  remoteBackupDirectory,
  runInstanceBackup,
  saveBackupPolicy,
  validateTimezone,
  verifyStoredBackup,
  type BackupPolicyView,
} from "../services/instanceBackups";
import { basename, resolve } from "node:path";
import { existsSync, statSync } from "node:fs";

const backups = new Hono<AppEnv>();

async function requireBackupAdmin(c: Context) {
  const { user } = await requireSuperAdmin(c);
  if (!(await canManageInstanceBackups(user.role, user.email))) {
    throw new HttpError(403, "Only an instance Super Admin can manage database backups.");
  }
  return user;
}

async function auditBackup(
  user: { id: string; workspaceId: string | null },
  action: string,
  entityId: string,
  summary: string,
) {
  await appendAuditEntry({
    workspaceId: user.workspaceId,
    actorId: user.id,
    action,
    entityType: "backup",
    entityId,
    summary,
    metadata: null,
  }).catch(() => undefined);
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new HttpError(400, `Use a whole number between ${min} and ${max}.`);
  }
  return number;
}

backups.get("/settings/backups", async (c) => {
  try {
    await requireBackupAdmin(c);
    return c.json(await backupOverview());
  } catch (error) {
    return handleRouteError(c, error);
  }
});

backups.patch("/settings/backups/policy", async (c) => {
  try {
    const user = await requireBackupAdmin(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const current = await getBackupPolicy();
    const timezone = typeof body.timezone === "string" ? body.timezone.trim() : current.timezone;
    if (!validateTimezone(timezone)) {
      throw new HttpError(400, "Choose a valid IANA timezone.");
    }
    const next: Partial<BackupPolicyView> = {
      enabled: boolean(body.enabled, current.enabled),
      timezone,
      dailyEnabled: boolean(body.dailyEnabled, current.dailyEnabled),
      dailyHour: boundedInt(body.dailyHour, current.dailyHour, 0, 23),
      dailyRetention: boundedInt(body.dailyRetention, current.dailyRetention, 1, 365),
      weeklyEnabled: boolean(body.weeklyEnabled, current.weeklyEnabled),
      weeklyDay: boundedInt(body.weeklyDay, current.weeklyDay, 0, 6),
      weeklyRetention: boundedInt(body.weeklyRetention, current.weeklyRetention, 1, 365),
      monthlyEnabled: boolean(body.monthlyEnabled, current.monthlyEnabled),
      monthlyDay: boundedInt(body.monthlyDay, current.monthlyDay, 1, 28),
      monthlyRetention: boundedInt(body.monthlyRetention, current.monthlyRetention, 1, 365),
      copyToRemote: boolean(body.copyToRemote, current.copyToRemote),
      encrypt: boolean(body.encrypt, current.encrypt),
    };
    if (next.enabled && !next.dailyEnabled && !next.weeklyEnabled && !next.monthlyEnabled) {
      throw new HttpError(400, "Enable at least one backup schedule.");
    }
    if (next.copyToRemote && !remoteBackupDirectory()) {
      throw new HttpError(400, "Configure BACKUP_REMOTE_DIR before enabling offsite copies.");
    }
    if (next.encrypt) {
      const error = encryptionKeyError();
      if (error) throw new HttpError(400, error);
    }
    const policy = await saveBackupPolicy(next);
    await auditBackup(
      user,
      "backup.policy_updated",
      "instance",
      `Updated instance backup policy (${policy.enabled ? "enabled" : "disabled"})`,
    );
    return c.json({ policy, overview: await backupOverview() });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

backups.post("/settings/backups/run", async (c) => {
  try {
    const user = await requireBackupAdmin(c);
    const result = await runInstanceBackup({ trigger: "manual", createdById: user.id });
    await auditBackup(
      user,
      "backup.created",
      result.id,
      result.status === "succeeded" ? "Created a manual database backup" : `Manual backup failed: ${result.error ?? "unknown error"}`,
    );
    if (result.status !== "succeeded") {
      return c.json(
        {
          error: result.error ?? "The backup did not complete.",
          run: result,
          overview: await backupOverview(),
        },
        500,
      );
    }
    return c.json({ run: result, overview: await backupOverview() }, 201);
  } catch (error) {
    if (error instanceof Error && /already running/i.test(error.message)) {
      return jsonError(c, 409, error.message);
    }
    return handleRouteError(c, error);
  }
});

backups.post("/settings/backups/:id/verify", async (c) => {
  try {
    const user = await requireBackupAdmin(c);
    const result = await verifyStoredBackup(c.req.param("id"));
    await auditBackup(
      user,
      "backup.verified",
      c.req.param("id"),
      result.ok ? "Verified a database backup" : `Backup verification failed: ${result.error ?? "unknown error"}`,
    );
    return c.json({ result, overview: await backupOverview() });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

backups.get("/settings/backups/:id/download", async (c) => {
  try {
    const user = await requireBackupAdmin(c);
    const run = await prismaUnscoped.backupRun.findUnique({ where: { id: c.req.param("id") } });
    if (!run || !run.path) return jsonError(c, 404, "That backup could not be found.");
    const attachment = c.req.query("file") === "attachments";
    const path = attachment ? run.attachmentsPath : run.path;
    if (!path) return jsonError(c, 404, "That backup file is not available.");
    const directory = backupDirectory();
    if (!resolve(path).startsWith(`${resolve(directory)}/`) || !existsSync(path)) {
      return jsonError(c, 404, "That backup file is no longer available.");
    }
    if (!statSync(path).isFile()) return jsonError(c, 404, "That backup file is not a regular file.");
    const filename = basename(path);
    await auditBackup(
      user,
      "backup.downloaded",
      run.id,
      `Downloaded backup ${attachment ? "attachment archive" : "database file"} ${filename}`,
    );
    return new Response(Bun.file(path), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename.replace(/[^a-z0-9._-]+/gi, "-")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

backups.delete("/settings/backups/:id", async (c) => {
  try {
    const user = await requireBackupAdmin(c);
    await deleteStoredBackup(c.req.param("id"));
    await auditBackup(user, "backup.deleted", c.req.param("id"), "Deleted a database backup");
    return c.json({ overview: await backupOverview() });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default backups;
