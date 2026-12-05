import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireLease, releaseLease } from "../lib/lease";
import { prismaUnscoped } from "../lib/prisma";
import { GLOBAL_AUDIT_CHAIN, verifyAuditChain } from "./auditChain";

/**
 * A daily, signed observation of every audit-chain head. Files are created with
 * O_EXCL, so a day's anchor is never rewritten; point AUDIT_ANCHOR_DIR at an
 * append-only mount or an offsite replica for an independent anchor.
 */
const VERSION = 1;
const FILE_PREFIX = "audit-anchors-";
const FILE_SUFFIX = ".json";
const SCHEDULER_LEASE = "audit-anchor-scheduler";

type AnchorEntry = {
  chainId: string;
  sequence: number;
  headHash: string;
  signature: string;
};

type AnchorBatch = {
  version: number;
  date: string;
  generatedAt: string;
  entries: AnchorEntry[];
  signature: string;
};

export type AuditAnchorFailure = { file?: string; chainId?: string; reason: string };

export type AuditAnchorVerification = {
  ok: boolean;
  files: number;
  entries: number;
  chains: number;
  failures: AuditAnchorFailure[];
};

function anchorDirectory(): string {
  const configured = process.env.AUDIT_ANCHOR_DIR?.trim();
  if (!configured) throw new Error("AUDIT_ANCHOR_DIR is required to write or verify audit anchors.");
  return resolve(configured);
}

function signingKey(): Buffer {
  const secret = process.env.AUDIT_ANCHOR_KEY?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("AUDIT_ANCHOR_KEY must be a random secret of at least 32 characters.");
  }
  return crypto.createHash("sha256").update(secret).digest();
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", signingKey()).update(payload).digest("hex");
}

function signatureMatches(expected: string, supplied: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function entryPayload(date: string, entry: Pick<AnchorEntry, "chainId" | "sequence" | "headHash">): string {
  return JSON.stringify(["moonlight-audit-anchor-entry", VERSION, date, entry.chainId, entry.sequence, entry.headHash]);
}

function batchPayload(batch: AnchorBatch): string {
  return JSON.stringify([
    "moonlight-audit-anchor-batch",
    batch.version,
    batch.date,
    batch.generatedAt,
    batch.entries.map((entry) => [entry.chainId, entry.sequence, entry.headHash, entry.signature]),
  ]);
}

export function auditAnchorDate(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function auditAnchorFile(date: string, directory = anchorDirectory()): string {
  return join(directory, `${FILE_PREFIX}${date}${FILE_SUFFIX}`);
}

function isEntry(value: unknown): value is AnchorEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.chainId === "string" &&
    entry.chainId.length > 0 &&
    Number.isInteger(entry.sequence) &&
    (entry.sequence as number) >= 0 &&
    typeof entry.headHash === "string" &&
    typeof entry.signature === "string"
  );
}

function isBatch(value: unknown): value is AnchorBatch {
  if (!value || typeof value !== "object") return false;
  const batch = value as Record<string, unknown>;
  return (
    batch.version === VERSION &&
    typeof batch.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(batch.date) &&
    typeof batch.generatedAt === "string" &&
    Array.isArray(batch.entries) &&
    batch.entries.every(isEntry) &&
    typeof batch.signature === "string"
  );
}

/** Writes one immutable anchor file for the day, or reports that it exists. */
export async function writeAuditAnchorSnapshot(
  options: { date?: string; now?: Date } = {},
): Promise<{ skipped: boolean; path: string; date: string; entries: number }> {
  const directory = anchorDirectory();
  signingKey(); // Fail before touching storage when the key is missing.
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  const now = options.now ?? new Date();
  const date = options.date ?? auditAnchorDate(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("The audit anchor date must be YYYY-MM-DD.");
  const path = auditAnchorFile(date, directory);
  if (existsSync(path)) return { skipped: true, path, date, entries: 0 };

  const heads = await prismaUnscoped.auditChain.findMany({ orderBy: { workspaceId: "asc" } });
  const entries: AnchorEntry[] = heads.map((head) => {
    const entry = {
      chainId: head.workspaceId,
      sequence: head.lastSequence,
      headHash: head.lastHash ?? "",
      signature: "",
    };
    entry.signature = sign(entryPayload(date, entry));
    return entry;
  });
  const batch: AnchorBatch = {
    version: VERSION,
    date,
    generatedAt: now.toISOString(),
    entries,
    signature: "",
  };
  batch.signature = sign(batchPayload(batch));

  try {
    writeFileSync(path, `${JSON.stringify(batch, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as { code?: string }).code === "EEXIST") {
      return { skipped: true, path, date, entries: 0 };
    }
    throw error;
  }
  return { skipped: false, path, date, entries: entries.length };
}

/**
 * Verifies every signature, then checks each chain's newest anchor against the
 * current chain prefix. A later legitimate append is fine; a changed or missing
 * anchored entry is reported as tampering.
 */
export async function verifyAuditAnchors(): Promise<AuditAnchorVerification> {
  const directory = anchorDirectory();
  signingKey(); // Fail clearly when the verification key is missing.
  if (!existsSync(directory)) {
    return {
      ok: false,
      files: 0,
      entries: 0,
      chains: 0,
      failures: [{ reason: `Audit anchor directory ${directory} does not exist.` }],
    };
  }

  const failures: AuditAnchorFailure[] = [];
  const names = readdirSync(directory)
    .filter((name) => name.startsWith(FILE_PREFIX) && name.endsWith(FILE_SUFFIX))
    .sort();
  if (names.length === 0) {
    return {
      ok: false,
      files: 0,
      entries: 0,
      chains: 0,
      failures: [{ reason: "No audit anchor files were found." }],
    };
  }
  const latest = new Map<string, { entry: AnchorEntry; date: string; generatedAt: string; file: string }>();
  let entryCount = 0;

  for (const name of names) {
    const file = join(directory, name);
    let batch: AnchorBatch;
    try {
      batch = JSON.parse(readFileSync(file, "utf8")) as AnchorBatch;
    } catch {
      failures.push({ file: name, reason: "The anchor file is not valid JSON." });
      continue;
    }
    if (!isBatch(batch)) {
      failures.push({ file: name, reason: "The anchor file has an invalid shape." });
      continue;
    }
    if (name !== `${FILE_PREFIX}${batch.date}${FILE_SUFFIX}`) {
      failures.push({ file: name, reason: "The anchor filename does not match its signed date." });
      continue;
    }
    if (!signatureMatches(sign(batchPayload(batch)), batch.signature)) {
      failures.push({ file: name, reason: "The anchor batch signature is invalid." });
      continue;
    }

    for (const entry of batch.entries) {
      entryCount += 1;
      if (!signatureMatches(sign(entryPayload(batch.date, entry)), entry.signature)) {
        failures.push({
          file: name,
          chainId: entry.chainId,
          reason: "The anchor entry signature is invalid.",
        });
        continue;
      }
      const previous = latest.get(entry.chainId);
      if (
        !previous ||
        batch.date > previous.date ||
        (batch.date === previous.date && batch.generatedAt > previous.generatedAt)
      ) {
        latest.set(entry.chainId, {
          entry,
          date: batch.date,
          generatedAt: batch.generatedAt,
          file: name,
        });
      }
    }
  }

  for (const [chainId, anchor] of latest) {
    if (anchor.entry.sequence === 0) continue;
    const workspaceId = chainId === GLOBAL_AUDIT_CHAIN ? null : chainId;
    const result = await verifyAuditChain(workspaceId, { limit: anchor.entry.sequence });
    if (!result.ok) {
      failures.push({
        file: anchor.file,
        chainId,
        reason: result.reason ?? "The anchored chain prefix is invalid.",
      });
      continue;
    }
    if (result.checked !== anchor.entry.sequence) {
      failures.push({
        file: anchor.file,
        chainId,
        reason: `The chain has ${result.checked} entries, but the anchor is for sequence ${anchor.entry.sequence}.`,
      });
      continue;
    }
    const row = await prismaUnscoped.auditLog.findFirst({
      where: { workspaceId, sequence: anchor.entry.sequence },
      select: { hash: true },
    });
    if (!row || row.hash !== anchor.entry.headHash) {
      failures.push({
        file: anchor.file,
        chainId,
        reason: "The entry at the anchored sequence does not match the signed head hash.",
      });
    }
  }

  return {
    ok: failures.length === 0,
    files: names.length,
    entries: entryCount,
    chains: latest.size,
    failures,
  };
}

/**
 * Writes once per UTC day after the configured hour. The database lease keeps
 * replicas single-owner; O_EXCL on the file covers a lease hand-off race.
 */
export function startAuditAnchorScheduler(log: (message: string) => void = console.log) {
  if (process.env.AUDIT_ANCHOR_SCHEDULER === "off") return () => undefined;
  if (!process.env.AUDIT_ANCHOR_DIR?.trim() || !process.env.AUDIT_ANCHOR_KEY?.trim()) {
    return () => undefined;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    const now = new Date();
    const configuredHour = Number(process.env.AUDIT_ANCHOR_HOUR_UTC ?? 2);
    const hour = Number.isInteger(configuredHour) ? Math.min(23, Math.max(0, configuredHour)) : 2;
    if (now.getUTCHours() < hour) return;
    const date = auditAnchorDate(now);
    try {
      if (existsSync(auditAnchorFile(date))) return;
      running = true;
      if (!(await acquireLease(SCHEDULER_LEASE, 5 * 60_000))) return;
      const result = await writeAuditAnchorSnapshot({ now, date });
      if (!result.skipped) log(`[audit-anchor] wrote ${result.path} (${result.entries} chains)`);
    } catch (error) {
      log(`[audit-anchor] ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await releaseLease(SCHEDULER_LEASE);
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
