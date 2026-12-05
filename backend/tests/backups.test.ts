import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { prismaUnscoped } from "../src/lib/prisma";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const ADMIN = "marcus.oyelaran@brightwavesolar.example";
const backupDir = mkdtempSync(join(tmpdir(), "moonlight-instance-backups-"));
let superAdmin: Session;
let admin: Session;
let backupId = "";
let extraWorkspaceId = "";
const originalInstanceAdmins = process.env.INSTANCE_ADMIN_EMAILS;

process.env.BACKUP_DIR = backupDir;
process.env.BACKUP_SCHEDULER = "off";
process.env.BACKUP_ENCRYPTION_KEY = "test-backup-key-with-32-characters";

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  admin = await login(ADMIN);
});

afterAll(async () => {
  if (extraWorkspaceId) {
    await prismaUnscoped.workspace.deleteMany({ where: { id: extraWorkspaceId } });
  }
  if (originalInstanceAdmins === undefined) delete process.env.INSTANCE_ADMIN_EMAILS;
  else process.env.INSTANCE_ADMIN_EMAILS = originalInstanceAdmins;
  await prismaUnscoped.backupPolicy.updateMany({
    where: { id: "instance" },
    data: { enabled: false },
  });
  await prismaUnscoped.backupRun.deleteMany({});
  rmSync(backupDir, { recursive: true, force: true });
});

describe("instance database backups", () => {
  it("only exposes the backup section to a Super Admin", async () => {
    const settings = await apiJson<{ canManageBackups: boolean }>(superAdmin, "/api/settings");
    expect(settings.canManageBackups).toBe(true);

    const denied = await request(admin, "/api/settings/backups");
    expect(denied.status).toBe(403);
    const deniedRun = await request(admin, "/api/settings/backups/run", { method: "POST", json: {} });
    expect(deniedRun.status).toBe(403);
  });

  it("validates the policy before saving", async () => {
    const badTimezone = await request(superAdmin, "/api/settings/backups/policy", {
      method: "PATCH",
      json: { timezone: "Mars/Olympus" },
    });
    expect(badTimezone.status).toBe(400);

    const noSchedules = await request(superAdmin, "/api/settings/backups/policy", {
      method: "PATCH",
      json: { enabled: true, dailyEnabled: false, weeklyEnabled: false, monthlyEnabled: false },
    });
    expect(noSchedules.status).toBe(400);

    const badRetention = await request(superAdmin, "/api/settings/backups/policy", {
      method: "PATCH",
      json: { dailyRetention: 0 },
    });
    expect(badRetention.status).toBe(400);
  });

  it("creates, verifies, exposes and deletes an encrypted backup", async () => {
    const saved = await apiJson<{ policy: { encrypt: boolean; dailyRetention: number } }>(
      superAdmin,
      "/api/settings/backups/policy",
      {
        method: "PATCH",
        json: {
          enabled: false,
          timezone: "UTC",
          dailyEnabled: true,
          weeklyEnabled: true,
          monthlyEnabled: true,
          dailyRetention: 7,
          weeklyRetention: 4,
          monthlyRetention: 3,
          encrypt: true,
        },
      },
    );
    expect(saved.policy.encrypt).toBe(true);
    expect(saved.policy.dailyRetention).toBe(7);

    const created = await apiJson<{
      run: { id: string; status: string };
      overview: {
        runs: {
          id: string;
          encrypted: boolean;
          canDownload: boolean;
          verifiedAt: string | null;
          restoreCommand: string | null;
        }[];
      };
    }>(superAdmin, "/api/settings/backups/run", { method: "POST", json: {} });
    expect(created.run.status).toBe("succeeded");
    backupId = created.run.id;
    const stored = created.overview.runs.find((run) => run.id === backupId);
    expect(stored?.encrypted).toBe(true);
    expect(stored?.canDownload).toBe(true);
    expect(stored?.verifiedAt).toBeTruthy();
    expect(stored?.restoreCommand).toContain("db:restore");

    const download = await request(superAdmin, `/api/settings/backups/${backupId}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("moonlight-");
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(1024);

    const verified = await apiJson<{ result: { ok: boolean } }>(
      superAdmin,
      `/api/settings/backups/${backupId}/verify`,
      { method: "POST", json: {} },
    );
    expect(verified.result.ok).toBe(true);

    const metrics = await request(superAdmin, "/api/metrics");
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain("moonlight_backup_last_success_age_seconds");

    const deleted = await apiJson<{ overview: { runs: { id: string; status: string }[] } }>(
      superAdmin,
      `/api/settings/backups/${backupId}`,
      { method: "DELETE" },
    );
    expect(deleted.overview.runs.find((run) => run.id === backupId)?.status).toBe("deleted");
  });

  it("requires an explicit instance allowlist once a second workspace exists", async () => {
    const workspace = await prismaUnscoped.workspace.create({
      data: { name: "Backup isolation test", slug: `backup-isolation-${Date.now().toString(36)}` },
      select: { id: true },
    });
    extraWorkspaceId = workspace.id;

    const denied = await request(superAdmin, "/api/settings/backups");
    expect(denied.status).toBe(403);

    process.env.INSTANCE_ADMIN_EMAILS = SUPER_ADMIN;
    const allowed = await request(superAdmin, "/api/settings/backups");
    expect(allowed.status).toBe(200);
  });
});
