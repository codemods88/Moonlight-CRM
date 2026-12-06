import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { prismaUnscoped } from "../lib/prisma";

export const MAX_OUTBOUND_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_OUTBOUND_ATTACHMENTS = 10;

/** Types that are never offered as a download or sent, regardless of filename. */
const BLOCKED_EXTENSIONS = new Set([
  "ade", "adp", "app", "bat", "chm", "cmd", "com", "cpl", "dll", "exe", "hta", "htm", "html",
  "ins", "isp", "jar", "js", "jse", "lib", "lnk", "mde", "msc", "msi", "msp", "mst", "pif",
  "ps1", "scr", "sct", "shb", "sys", "vb", "vbe", "vbs", "vxd", "wsc", "wsf", "wsh",
]);

const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "application/zip",
  "application/json",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/octet-stream",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "text/plain",
]);

export type AttachmentInspection = {
  status: "clean" | "quarantined";
  detail: string | null;
};

function extensionOf(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const dot = clean.lastIndexOf(".");
  return dot === -1 ? "" : clean.slice(dot + 1);
}

/** Detects executable magic bytes even when the extension lies. */
function executableMagic(bytes: Buffer): string | null {
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return "Windows executable";
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    return "ELF executable";
  }
  if (bytes.length >= 4) {
    const magic = bytes.readUInt32BE(0);
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return "Mach-O executable";
  }
  if (bytes.length >= 4 && bytes.subarray(0, 2).toString("latin1") === "#!") return "script with a shebang";
  return null;
}

function scannerTimeoutMs(): number {
  const value = Number(process.env.ATTACHMENT_SCANNER_TIMEOUT_MS);
  if (!Number.isFinite(value) || value <= 0) return 10_000;
  return Math.min(Math.max(Math.floor(value), 500), 60_000);
}

/**
 * Runs an operator-configured scanner with no shell and no inherited network
 * access control beyond the process itself. Exit 0 is clean, exit 1 is a
 * detection, anything else (including timeout) fails closed as quarantined.
 */
function externalScan(bytes: Buffer): AttachmentInspection | null {
  const command = process.env.ATTACHMENT_SCANNER_COMMAND?.trim();
  if (!command) return null;
  const directory = mkdtempSync(join(tmpdir(), "moonlight-scan-"));
  const target = join(directory, "attachment.bin");
  try {
    writeFileSync(target, bytes, { mode: 0o600 });
    const result = Bun.spawnSync({
      cmd: [command, target],
      stdout: "pipe",
      stderr: "pipe",
      timeout: scannerTimeoutMs(),
    });
    const output = Buffer.concat([
      Buffer.from(result.stdout ?? []),
      Buffer.from(result.stderr ?? []),
    ])
      .toString("utf8")
      .trim()
      .slice(0, 500);
    if (result.signalCode) {
      return {
        status: "quarantined",
        detail: `Attachment scanner stopped (${result.signalCode}).`,
      };
    }
    if (result.exitCode === 0) return { status: "clean", detail: null };
    if (result.exitCode === 1) {
      return { status: "quarantined", detail: output || "Attachment scanner flagged the file." };
    }
    return {
      status: "quarantined",
      detail: `Attachment scanner failed with exit ${result.exitCode ?? "unknown"}${output ? `: ${output}` : ""}`,
    };
  } catch (error) {
    return {
      status: "quarantined",
      detail: `Attachment scanner could not run: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Applies the built-in policy first, then an optional external scanner. The
 * built-in policy always wins, and scanner errors fail closed.
 */
export function inspectAttachment(
  filename: string,
  contentType: string,
  bytes: Buffer,
): AttachmentInspection {
  const extension = extensionOf(filename);
  if (BLOCKED_EXTENSIONS.has(extension)) {
    return { status: "quarantined", detail: `Blocked file type: .${extension}` };
  }
  const magic = executableMagic(bytes);
  if (magic) return { status: "quarantined", detail: `Blocked content: ${magic}` };
  const type = (contentType || "application/octet-stream").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_CONTENT_TYPES.has(type) && !type.startsWith("image/") && !type.startsWith("text/")) {
    return { status: "quarantined", detail: `Blocked content type: ${type}` };
  }
  return externalScan(bytes) ?? { status: "clean", detail: null };
}

/** Asynchronous callers share the same policy and scanner. */
export async function scanAttachment(
  filename: string,
  contentType: string,
  bytes: Buffer,
): Promise<AttachmentInspection> {
  return inspectAttachment(filename, contentType, bytes);
}

function storageDirectory(): string | null {
  const directory = process.env.MAILBOX_ATTACHMENT_DIR?.trim();
  return directory ? directory : null;
}

export function attachmentStorageBackend(): "filesystem" | "database" {
  return storageDirectory() ? "filesystem" : "database";
}

/** Writes bytes outside the database when a storage directory is configured. */
export async function storeAttachmentBytes(
  bytes: Buffer,
): Promise<{ storageKey: string | null; sha256: string; content: Buffer }> {
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const directory = storageDirectory();
  if (!directory) return { storageKey: null, sha256, content: bytes };
  const target = join(directory, sha256.slice(0, 2), sha256);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { mode: 0o600 });
  // The database keeps an empty blob when the content lives on disk.
  return { storageKey: sha256, sha256, content: Buffer.alloc(0) };
}

export async function readAttachmentBytes(row: {
  storageKey?: string | null;
  content: Uint8Array;
}): Promise<Buffer> {
  if (row.storageKey) {
    if (!/^[a-f0-9]{64}$/.test(row.storageKey)) throw new Error("Invalid attachment storage key.");
    const directory = storageDirectory();
    if (!directory) throw new Error("Attachment storage is not configured on this instance.");
    return readFile(join(directory, row.storageKey.slice(0, 2), row.storageKey));
  }
  return Buffer.from(row.content);
}

export async function deleteAttachmentBytes(storageKey: string | null | undefined): Promise<void> {
  const directory = storageDirectory();
  if (!storageKey || !directory || !/^[a-f0-9]{64}$/.test(storageKey)) return;
  await unlink(join(directory, storageKey.slice(0, 2), storageKey)).catch(() => undefined);
}

/**
 * Content-addressed files can be shared by inbound and outbound rows across
 * workspaces. Unlink only after both tables confirm no row still references
 * the file; otherwise deleting one tenant's attachment corrupts another's.
 */
export async function deleteUnreferencedAttachmentBytes(
  storageKey: string | null | undefined,
): Promise<void> {
  if (!storageKey) return;
  const [inbound, outbound] = await Promise.all([
    prismaUnscoped.mailboxAttachment.count({ where: { storageKey } }),
    prismaUnscoped.emailOutboxAttachment.count({ where: { storageKey } }),
  ]);
  if (inbound + outbound > 0) return;
  await deleteAttachmentBytes(storageKey);
}

function attachmentSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required to sign attachment links.");
  return secret;
}

/** Short-lived download token bound to one attachment and one user. */
export function attachmentDownloadToken(attachmentId: string, userId: string, ttlMs = 5 * 60_000): string {
  const expires = Date.now() + ttlMs;
  const payload = Buffer.from(JSON.stringify({ a: attachmentId, u: userId, e: expires })).toString("base64url");
  const signature = crypto.createHmac("sha256", attachmentSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifyAttachmentDownloadToken(
  token: string,
  attachmentId: string,
  userId: string,
  now = Date.now(),
): void {
  const [payload, signature] = String(token ?? "").split(".");
  if (!payload || !signature) throw new Error("Invalid attachment link.");
  const expected = crypto.createHmac("sha256", attachmentSecret()).update(payload).digest("base64url");
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !crypto.timingSafeEqual(supplied, wanted)) {
    throw new Error("Invalid attachment link.");
  }
  const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    a?: string;
    u?: string;
    e?: number;
  };
  if (parsed.a !== attachmentId || parsed.u !== userId || !parsed.e || parsed.e < now) {
    throw new Error("This attachment link expired. Open the message again.");
  }
}
