import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { acquireLease, releaseLease } from "../lib/lease";
import { prismaUnscoped } from "../lib/prisma";
import { backupEncryptionKey } from "../../../scripts/backup-crypto";
import { sendAlertWebhook } from "./observability";

export type BackupTrigger = "manual" | "daily" | "weekly" | "monthly";
export type BackupPolicyView = {
  id: string;
  enabled: boolean;
  timezone: string;
  dailyEnabled: boolean;
  dailyHour: number;
  dailyRetention: number;
  weeklyEnabled: boolean;
  weeklyDay: number;
  weeklyRetention: number;
  monthlyEnabled: boolean;
  monthlyDay: number;
  monthlyRetention: number;
  copyToRemote: boolean;
  encrypt: boolean;
  lastDailyAt: Date | null;
  lastWeeklyAt: Date | null;
  lastMonthlyAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
};

type BackupPolicyRow = BackupPolicyView & { updatedAt: Date };

const DEFAULT_POLICY: BackupPolicyView = {
  id: "instance",
  enabled: false,
  timezone: "UTC",
  dailyEnabled: true,
  dailyHour: 2,
  dailyRetention: 30,
  weeklyEnabled: true,
  weeklyDay: 0,
  weeklyRetention: 12,
  monthlyEnabled: true,
  monthlyDay: 1,
  monthlyRetention: 12,
  copyToRemote: false,
  encrypt: false,
  lastDailyAt: null,
  lastWeeklyAt: null,
  lastMonthlyAt: null,
  lastSuccessAt: null,
  lastError: null,
};

const RUNNING_LEASE = "instance-backup-job";
const SCHEDULER_LEASE = "instance-backup-scheduler";

export function backupDirectory(): string {
  return resolve(process.env.BACKUP_DIR?.trim() || join(process.cwd(), "backups"));
}

export function remoteBackupDirectory(): string | null {
  const value = process.env.BACKUP_REMOTE_DIR?.trim();
  return value ? resolve(value) : null;
}

export function encryptionConfigured(): boolean {
  try {
    return Boolean(backupEncryptionKey());
  } catch {
    return false;
  }
}

export function encryptionKeyError(): string | null {
  try {
    backupEncryptionKey();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "BACKUP_ENCRYPTION_KEY is invalid.";
  }
}

export async function canManageInstanceBackups(role: string, email: string): Promise<boolean> {
  if (role !== "super_admin") return false;
  const workspaces = await prismaUnscoped.workspace.count();
  if (workspaces <= 1) return true;
  const allowed = (process.env.INSTANCE_ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(email.toLowerCase());
}

export async function getBackupPolicy(): Promise<BackupPolicyView> {
  const row = await prismaUnscoped.backupPolicy.findUnique({ where: { id: "instance" } });
  return row ? toPolicyView(row) : { ...DEFAULT_POLICY };
}

function toPolicyView(row: BackupPolicyRow): BackupPolicyView {
  const { updatedAt: _updatedAt, ...policy } = row;
  return policy;
}

export async function saveBackupPolicy(input: Partial<BackupPolicyView>): Promise<BackupPolicyView> {
  const current = await getBackupPolicy();
  const next: BackupPolicyView = { ...current, ...input, id: "instance" };
  const row = await prismaUnscoped.backupPolicy.upsert({
    where: { id: "instance" },
    create: next,
    update: next,
  });
  return toPolicyView(row);
}

export function validateTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

async function hashFile(path: string): Promise<string> {
  const hasher = createHash("sha256");
  for await (const chunk of Bun.file(path).stream()) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
}

function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    chmodSync(directory, 0o700);
  } catch {
    /* non-POSIX filesystems may not support chmod */
  }
}

function isInside(directory: string, path: string): boolean {
  const root = resolve(directory) + sep;
  return resolve(path).startsWith(root);
}

function parseBackupOutput(stdout: string): { path: string; attachments: string | null; encrypted: boolean; provider: string } {
  const line = stdout
    .trim()
    .split(/\r?\n/)
    .reverse()
    .find((value) => value.startsWith("{"));
  if (!line) throw new Error("The backup script did not return a result.");
  const parsed = JSON.parse(line) as {
    path?: unknown;
    attachments?: unknown;
    encrypted?: unknown;
    provider?: unknown;
  };
  if (typeof parsed.path !== "string" || !parsed.path) {
    throw new Error("The backup script did not return a backup path.");
  }
  return {
    path: parsed.path,
    attachments: typeof parsed.attachments === "string" && parsed.attachments ? parsed.attachments : null,
    encrypted: parsed.encrypted === true,
    provider: typeof parsed.provider === "string" ? parsed.provider : "unknown",
  };
}

async function verifyBackupFile(path: string): Promise<void> {
  const script = join(process.cwd(), "scripts", "restore-db.ts");
  const proc = Bun.spawn({
    cmd: [process.execPath, script, path, "--verify-only"],
    cwd: process.cwd(),
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`Backup verification failed${stderr.trim() ? `: ${stderr.trim()}` : "."}`);
  }
  if (!stdout.includes("[verify] ok")) {
    throw new Error("Backup verification did not report a valid backup.");
  }
}

async function copyToRemote(local: string, remoteDirectory: string): Promise<string> {
  ensurePrivateDirectory(remoteDirectory);
  const target = join(remoteDirectory, basename(local));
  copyFileSync(local, target);
  try {
    chmodSync(target, 0o600);
  } catch {
    /* non-POSIX filesystems may not support chmod */
  }
  return target;
}

async function refreshPolicyLastSuccess(): Promise<void> {
  const latest = await prismaUnscoped.backupRun.findFirst({
    where: { status: "succeeded", prunedAt: null, path: { not: null } },
    orderBy: { completedAt: "desc" },
    select: { completedAt: true },
  });
  await prismaUnscoped.backupPolicy.updateMany({
    where: { id: "instance" },
    data: { lastSuccessAt: latest?.completedAt ?? null },
  });
}

async function pruneRetention(policy: BackupPolicyView): Promise<number> {
  const rules: { trigger: BackupTrigger; keep: number }[] = [
    { trigger: "daily", keep: policy.dailyRetention },
    { trigger: "weekly", keep: policy.weeklyRetention },
    { trigger: "monthly", keep: policy.monthlyRetention },
  ];
  let pruned = 0;
  for (const rule of rules) {
    const rows = await prismaUnscoped.backupRun.findMany({
      where: {
        trigger: rule.trigger,
        status: "succeeded",
        prunedAt: null,
        path: { not: null },
      },
      orderBy: { startedAt: "desc" },
      skip: Math.max(1, rule.keep),
      select: { id: true, path: true, attachmentsPath: true, remotePath: true, remoteAttachmentsPath: true },
    });
    for (const row of rows) {
      for (const path of [row.path, row.attachmentsPath, row.remotePath, row.remoteAttachmentsPath]) {
        if (path) rmSync(path, { force: true });
      }
      await prismaUnscoped.backupRun.update({
        where: { id: row.id },
        data: { prunedAt: new Date(), status: "pruned" },
      });
      pruned += 1;
    }
  }
  if (pruned) await refreshPolicyLastSuccess();
  return pruned;
}

async function alertBackupFailure(message: string, trigger: string): Promise<void> {
  await sendAlertWebhook({
    type: "backup_failed",
    workspaceId: "instance",
    title: "Moonlight database backup failed",
    body: `${trigger} backup: ${message}`,
    metadata: { trigger },
  });
}

export async function runInstanceBackup(options: {
  trigger: BackupTrigger;
  createdById?: string | null;
}): Promise<{ id: string; status: string; error: string | null }> {
  const policy = await getBackupPolicy();
  if (policy.encrypt && !encryptionConfigured()) {
    throw new Error(encryptionKeyError() ?? "Backup encryption is not configured.");
  }
  if (policy.copyToRemote && !remoteBackupDirectory()) {
    throw new Error("Remote backup copies are enabled but BACKUP_REMOTE_DIR is not configured.");
  }
  const leased = await acquireLease(RUNNING_LEASE, 30 * 60_000);
  if (!leased) throw new Error("A backup is already running.");
  let run: { id: string };
  try {
    run = await prismaUnscoped.backupRun.create({
      data: {
        trigger: options.trigger,
        status: "running",
        createdById: options.createdById ?? null,
      },
      select: { id: true },
    });
  } catch (error) {
    await releaseLease(RUNNING_LEASE);
    throw error;
  }

  try {
    const directory = backupDirectory();
    ensurePrivateDirectory(directory);
    const script = join(process.cwd(), "scripts", "backup-db.ts");
    const args = [process.execPath, script, "--out", directory, "--json"];
    if (policy.encrypt) args.push("--encrypt");
    const proc = Bun.spawn({
      cmd: args,
      cwd: process.cwd(),
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (code !== 0) {
      throw new Error(stderr.trim() || `Backup process exited with status ${code}.`);
    }
    const output = parseBackupOutput(stdout);
    if (!existsSync(output.path)) throw new Error("The backup file was not created.");
    if (!isInside(directory, output.path)) throw new Error("The backup was written outside BACKUP_DIR.");
    if (output.attachments && !isInside(directory, output.attachments)) {
      throw new Error("The attachment archive was written outside BACKUP_DIR.");
    }
    const sizeBytes = statSync(output.path).size;
    const sha256 = await hashFile(output.path);

    let verificationError: string | null = null;
    try {
      await verifyBackupFile(output.path);
    } catch (error) {
      verificationError = error instanceof Error ? error.message : String(error);
    }

    let remotePath: string | null = null;
    let remoteAttachmentsPath: string | null = null;
    const remote = remoteBackupDirectory();
    if (remote && policy.copyToRemote && !verificationError) {
      remotePath = await copyToRemote(output.path, remote);
      if (output.attachments) remoteAttachmentsPath = await copyToRemote(output.attachments, remote);
    }

    const verified = !verificationError;
    const completedAt = new Date();
    await prismaUnscoped.backupRun.update({
      where: { id: run.id },
      data: {
        status: verified ? "succeeded" : "failed",
        filename: basename(output.path),
        path: output.path,
        attachmentsPath: output.attachments,
        remotePath,
        remoteAttachmentsPath,
        sizeBytes,
        sha256,
        attachmentsIncluded: Boolean(output.attachments),
        encrypted: output.encrypted,
        verifiedAt: verified ? completedAt : null,
        verificationError,
        error: verificationError,
        completedAt,
      },
    });
    await prismaUnscoped.backupPolicy.upsert({
      where: { id: "instance" },
      create: {
        ...DEFAULT_POLICY,
        lastSuccessAt: verified ? completedAt : null,
        lastError: verificationError,
      },
      update: {
        lastSuccessAt: verified ? completedAt : undefined,
        lastError: verificationError,
      },
    });
    if (verified) await pruneRetention(policy);
    if (!verified && verificationError) await alertBackupFailure(verificationError, options.trigger);
    return { id: run.id, status: verified ? "succeeded" : "failed", error: verificationError };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prismaUnscoped.backupRun.update({
      where: { id: run.id },
      data: { status: "failed", error: message, completedAt: new Date() },
    });
    await prismaUnscoped.backupPolicy
      .upsert({
        where: { id: "instance" },
        create: { ...DEFAULT_POLICY, lastError: message },
        update: { lastError: message },
      })
      .catch(() => undefined);
    await alertBackupFailure(message, options.trigger);
    return { id: run.id, status: "failed", error: message };
  } finally {
    await releaseLease(RUNNING_LEASE);
  }
}

export async function verifyStoredBackup(id: string): Promise<{ ok: boolean; error: string | null }> {
  const run = await prismaUnscoped.backupRun.findUnique({ where: { id } });
  if (!run?.path || !existsSync(run.path)) {
    throw new Error("The backup file is no longer available.");
  }
  try {
    await verifyBackupFile(run.path);
    const now = new Date();
    await prismaUnscoped.backupRun.update({
      where: { id },
      data: { status: "succeeded", verifiedAt: now, verificationError: null, error: null },
    });
    return { ok: true, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await prismaUnscoped.backupRun.update({
      where: { id },
      data: { status: "failed", verificationError: message, error: message },
    });
    return { ok: false, error: message };
  }
}

export async function deleteStoredBackup(id: string): Promise<void> {
  const run = await prismaUnscoped.backupRun.findUnique({ where: { id } });
  if (!run) throw new Error("That backup could not be found.");
  if (run.status === "running") throw new Error("A running backup cannot be deleted.");
  for (const path of [run.path, run.attachmentsPath, run.remotePath, run.remoteAttachmentsPath]) {
    if (path) rmSync(path, { force: true });
  }
  await prismaUnscoped.backupRun.update({
    where: { id },
    data: { status: "deleted", prunedAt: new Date() },
  });
  await refreshPolicyLastSuccess();
}

export async function backupOverview(): Promise<{
  policy: BackupPolicyView;
  runs: Array<{
    id: string;
    trigger: string;
    status: string;
    filename: string | null;
    sizeBytes: number | null;
    sha256: string | null;
    attachmentsIncluded: boolean;
    encrypted: boolean;
    verifiedAt: Date | null;
    verificationError: string | null;
    error: string | null;
    startedAt: Date;
    completedAt: Date | null;
    prunedAt: Date | null;
    canDownload: boolean;
    canDownloadAttachments: boolean;
    restoreCommand: string | null;
  }>;
  storage: {
    directory: string;
    remoteConfigured: boolean;
    encryptionConfigured: boolean;
  };
  nextRuns: { daily: string | null; weekly: string | null; monthly: string | null };
}> {
  const [policy, rows] = await Promise.all([
    getBackupPolicy(),
    prismaUnscoped.backupRun.findMany({ orderBy: { startedAt: "desc" }, take: 50 }),
  ]);
  return {
    policy,
    runs: rows.map((run) => {
      const canDownload = Boolean(run.path && existsSync(run.path));
      return {
        id: run.id,
        trigger: run.trigger,
        status: run.status,
        filename: run.filename,
        sizeBytes: run.sizeBytes,
        sha256: run.sha256,
        attachmentsIncluded: run.attachmentsIncluded,
        encrypted: run.encrypted,
        verifiedAt: run.verifiedAt,
        verificationError: run.verificationError,
        error: run.error,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        prunedAt: run.prunedAt,
        canDownload,
        canDownloadAttachments: Boolean(run.attachmentsPath && existsSync(run.attachmentsPath)),
        restoreCommand: canDownload && run.path ? `bun run db:restore ${quoteShell(run.path)} --force` : null,
      };
    }),
    storage: {
      directory: backupDirectory(),
      remoteConfigured: Boolean(remoteBackupDirectory()),
      encryptionConfigured: encryptionConfigured(),
    },
    nextRuns: nextRuns(policy),
  };
}

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function zonedParts(
  date: Date,
  timezone: string,
): {
  year: number;
  month: number;
  day: number;
  dateKey: string;
  monthKey: string;
  hour: number;
  minute: number;
  weekday: number;
} {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    monthKey: `${parts.year}-${parts.month}`,
    hour: Number(parts.hour === "24" ? "0" : parts.hour),
    minute: Number(parts.minute ?? "0"),
    weekday: weekdays[parts.weekday ?? ""] ?? 0,
  };
}

function localWallToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  timezone: string,
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, 0, 0);
  let guess = new Date(wall);
  for (let iteration = 0; iteration < 2; iteration += 1) {
    const current = zonedParts(guess, timezone);
    const asUtc = Date.UTC(current.year, current.month - 1, current.day, current.hour, current.minute);
    guess = new Date(wall - (asUtc - guess.getTime()));
  }
  return guess;
}

function localLabel(date: Date, timezone: string): string {
  const parts = zonedParts(date, timezone);
  return `${parts.dateKey} ${String(parts.hour).padStart(2, "0")}:00 ${timezone}`;
}

function nextRuns(policy: BackupPolicyView): { daily: string | null; weekly: string | null; monthly: string | null } {
  const now = new Date();
  const current = zonedParts(now, policy.timezone);
  const result: { daily: string | null; weekly: string | null; monthly: string | null } = {
    daily: null,
    weekly: null,
    monthly: null,
  };
  if (!policy.enabled) return result;
  if (policy.dailyEnabled) {
    let next = localWallToUtc(current.year, current.month, current.day, policy.dailyHour, policy.timezone);
    if (next <= now) next = localWallToUtc(current.year, current.month, current.day + 1, policy.dailyHour, policy.timezone);
    result.daily = localLabel(next, policy.timezone);
  }
  if (policy.weeklyEnabled) {
    let days = (policy.weeklyDay - current.weekday + 7) % 7;
    let next = localWallToUtc(current.year, current.month, current.day + days, policy.dailyHour, policy.timezone);
    if (next <= now) {
      days += 7;
      next = localWallToUtc(current.year, current.month, current.day + days, policy.dailyHour, policy.timezone);
    }
    result.weekly = localLabel(next, policy.timezone);
  }
  if (policy.monthlyEnabled) {
    const day = Math.min(28, Math.max(1, policy.monthlyDay));
    let next = localWallToUtc(current.year, current.month, day, policy.dailyHour, policy.timezone);
    if (next <= now) next = localWallToUtc(current.year, current.month + 1, day, policy.dailyHour, policy.timezone);
    result.monthly = localLabel(next, policy.timezone);
  }
  return result;
}

function dueTrigger(policy: BackupPolicyView, now: Date): BackupTrigger | null {
  if (!policy.enabled) return null;
  const current = zonedParts(now, policy.timezone);
  if (policy.dailyEnabled && current.hour >= policy.dailyHour) {
    const last = policy.lastDailyAt ? zonedParts(policy.lastDailyAt, policy.timezone) : null;
    if (last?.dateKey !== current.dateKey) return "daily";
  }
  if (policy.weeklyEnabled && current.weekday === policy.weeklyDay && current.hour >= policy.dailyHour) {
    const last = policy.lastWeeklyAt ? zonedParts(policy.lastWeeklyAt, policy.timezone) : null;
    if (last?.dateKey !== current.dateKey) return "weekly";
  }
  if (
    policy.monthlyEnabled &&
    current.dateKey.endsWith(`-${String(Math.min(28, policy.monthlyDay)).padStart(2, "0")}`) &&
    current.hour >= policy.dailyHour
  ) {
    const last = policy.lastMonthlyAt ? zonedParts(policy.lastMonthlyAt, policy.timezone) : null;
    if (last?.monthKey !== current.monthKey) return "monthly";
  }
  return null;
}

let backupSchedulerRunning = false;

/** Runs one due schedule per minute. The database lease keeps replicas single-owner. */
export function startBackupScheduler(log: (message: string) => void = console.log) {
  if (process.env.BACKUP_SCHEDULER === "off") return () => undefined;
  const tick = async () => {
    if (backupSchedulerRunning) return;
    backupSchedulerRunning = true;
    try {
      if (!(await acquireLease(SCHEDULER_LEASE, 50_000))) return;
      const policy = await getBackupPolicy();
      const due = dueTrigger(policy, new Date());
      if (!due) return;
      const now = new Date();
      await prismaUnscoped.backupPolicy.update({
        where: { id: "instance" },
        data:
          due === "daily"
            ? { lastDailyAt: now }
            : due === "weekly"
              ? { lastWeeklyAt: now }
              : { lastMonthlyAt: now },
      });
      await releaseLease(SCHEDULER_LEASE);
      const result = await runInstanceBackup({ trigger: due });
      if (result.status !== "succeeded") {
        log(`[backup-scheduler] ${due} backup failed: ${result.error ?? "unknown error"}`);
      }
    } catch (error) {
      log(`[backup-scheduler] ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await releaseLease(SCHEDULER_LEASE);
      backupSchedulerRunning = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
