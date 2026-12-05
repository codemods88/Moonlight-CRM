/**
 * Attachment archive support for the database backup and restore scripts.
 *
 * A backup writes a sibling `<database>-attachments.tar.gz`. The archive
 * contains `manifest.json` plus `attachments/` mirroring MAILBOX_ATTACHMENT_DIR.
 * Restore extracts into a staging directory, rejects absolute/`..` paths and
 * links, verifies every size and SHA-256 from the manifest, then swaps the
 * staged tree into place. Nothing is written to the live attachment directory
 * until the whole archive has validated.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export type AttachmentManifestEntry = {
  path: string;
  size: number;
  sha256: string;
};

export type AttachmentManifest = {
  version: 1;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  entries: AttachmentManifestEntry[];
};

export type PreparedAttachmentRestore = {
  stage: string;
  attachments: string;
  destination: string;
  fileCount: number;
  totalBytes: number;
};

const MANIFEST = "manifest.json";
const ATTACHMENTS = "attachments";

function tarCommand(): string {
  return process.env.TAR?.trim() || "tar";
}

function runTar(args: string[]): string {
  const command = tarCommand();
  let result: ReturnType<typeof Bun.spawnSync>;
  try {
    result = Bun.spawnSync({
      cmd: [command, ...args],
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    throw new Error(`"${command}" is required to archive attachments; install tar or set TAR.`);
  }
  if (result.exitCode !== 0) {
    const stderr = Buffer.from(result.stderr).toString("utf8").trim();
    throw new Error(`tar ${args[0]} failed${stderr ? `: ${stderr}` : ""}`);
  }
  return Buffer.from(result.stdout).toString("utf8");
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function safeRelativePath(value: string): boolean {
  if (!value || value.includes("\\")) return false;
  for (const character of value) {
    if (character.charCodeAt(0) < 32) return false;
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return value.split("/").every((part) => part && part !== "." && part !== "..");
}

function normalizedEntry(name: string): string | null {
  let value = name.replace(/\r$/, "");
  while (value.startsWith("./")) value = value.slice(2);
  if (value === "." || value === "") return null;
  if (value.endsWith("/")) value = value.slice(0, -1);
  return value;
}

function listFiles(root: string, prefix = ""): AttachmentManifestEntry[] {
  if (!isDirectory(root)) throw new Error(`attachment directory not found at ${root}`);
  const entries: AttachmentManifestEntry[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!safeRelativePath(relative)) {
      throw new Error(`unsafe attachment filename: ${relative}`);
    }
    const full = join(root, relative);
    if (entry.isSymbolicLink()) {
      throw new Error(`attachment directory contains a symlink: ${relative}`);
    }
    if (entry.isDirectory()) {
      entries.push(...listFiles(root, relative));
    } else if (entry.isFile()) {
      const size = statSync(full).size;
      entries.push({ path: relative, size, sha256: sha256File(full) });
    } else {
      throw new Error(`attachment directory contains a non-regular file: ${relative}`);
    }
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function stageAttachments(root: string, stage: string): AttachmentManifest {
  const entries = listFiles(root);
  const attachments = join(stage, ATTACHMENTS);
  mkdirSync(attachments, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const source = join(root, entry.path);
    const target = join(attachments, entry.path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    try {
      // Hard links avoid copying a large attachment tree into the staging area.
      linkSync(source, target);
    } catch {
      copyFileSync(source, target);
    }
    chmodSync(target, 0o600);
  }
  const manifest: AttachmentManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    fileCount: entries.length,
    totalBytes: entries.reduce((total, entry) => total + entry.size, 0),
    entries,
  };
  writeFileSync(join(stage, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return manifest;
}

/** Creates a gzipped tar beside the database backup and returns its path. */
export function createAttachmentsArchive(
  directory: string,
  archive: string,
): { archive: string; manifest: AttachmentManifest } {
  if (!isDirectory(directory)) {
    throw new Error(`attachment directory not found at ${directory}`);
  }
  const stage = mkdtempSync(join(dirname(archive), ".moonlight-attachments-"));
  try {
    const manifest = stageAttachments(resolve(directory), stage);
    runTar(["-czf", archive, "-C", stage, "."]);
    chmodSync(archive, 0o600);
    return { archive, manifest };
  } catch (error) {
    rmSync(archive, { force: true });
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function readManifest(stage: string): AttachmentManifest {
  const path = join(stage, MANIFEST);
  if (!existsSync(path) || lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) {
    throw new Error("attachment archive is missing a regular manifest.json");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new Error("attachment archive has an unreadable manifest.json");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("invalid attachment manifest");
  const manifest = parsed as Partial<AttachmentManifest>;
  if (manifest.version !== 1 || !Array.isArray(manifest.entries)) {
    throw new Error("unsupported attachment manifest version");
  }
  if (!Number.isInteger(manifest.fileCount) || !Number.isInteger(manifest.totalBytes)) {
    throw new Error("invalid attachment manifest counts");
  }
  const seen = new Set<string>();
  let total = 0;
  for (const entry of manifest.entries) {
    if (!entry || typeof entry !== "object") throw new Error("invalid attachment manifest entry");
    if (typeof entry.path !== "string" || typeof entry.sha256 !== "string") {
      throw new Error("invalid attachment manifest entry");
    }
    if (!safeRelativePath(entry.path) || seen.has(entry.path)) {
      throw new Error(`duplicate or unsafe attachment path: ${entry.path}`);
    }
    if (!Number.isInteger(entry.size) || entry.size < 0 || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`invalid attachment manifest entry: ${entry.path}`);
    }
    seen.add(entry.path);
    total += entry.size;
  }
  if (manifest.fileCount !== manifest.entries.length || manifest.totalBytes !== total) {
    throw new Error("attachment manifest counts do not match its entries");
  }
  return manifest as AttachmentManifest;
}

function validateArchiveEntries(archive: string): void {
  const names = runTar(["-tzf", archive])
    .split("\n")
    .map(normalizedEntry)
    .filter((name): name is string => name !== null);
  if (!names.includes(MANIFEST)) throw new Error("attachment archive is missing manifest.json");
  for (const name of names) {
    if (name !== MANIFEST && !safeRelativePath(name)) {
      throw new Error(`attachment archive contains an unsafe path: ${name}`);
    }
    if (name !== MANIFEST && name !== ATTACHMENTS && !name.startsWith(`${ATTACHMENTS}/`)) {
      throw new Error(`attachment archive contains an unexpected path: ${name}`);
    }
  }
  // GNU tar prints the entry type in the first column. Only regular files and
  // directories are accepted; links and device nodes are rejected before extraction.
  for (const line of runTar(["-tvzf", archive]).split("\n")) {
    if (!line.trim()) continue;
    if (line[0] !== "-" && line[0] !== "d") {
      throw new Error("attachment archive contains a link or special file");
    }
  }
}

function verifyExtracted(stage: string, manifest: AttachmentManifest): void {
  const attachments = join(stage, ATTACHMENTS);
  const files = new Map<string, AttachmentManifestEntry>();
  if (existsSync(attachments)) {
    for (const entry of listFiles(attachments)) files.set(entry.path, entry);
  }
  if (files.size !== manifest.entries.length) {
    throw new Error("attachment archive contents do not match the manifest");
  }
  for (const expected of manifest.entries) {
    const actual = files.get(expected.path);
    if (!actual || actual.size !== expected.size || actual.sha256 !== expected.sha256) {
      throw new Error(`attachment checksum mismatch for ${expected.path}`);
    }
  }
  if (!existsSync(attachments)) mkdirSync(attachments, { recursive: true, mode: 0o700 });
}

/** Validates and extracts an archive into a staging directory beside its destination. */
export function prepareAttachmentsRestore(
  archive: string,
  destination: string,
): PreparedAttachmentRestore {
  if (!existsSync(archive)) throw new Error(`attachment archive not found at ${archive}`);
  const target = resolve(destination);
  if (existsSync(target) && !isDirectory(target)) {
    throw new Error(`attachment destination is not a directory: ${target}`);
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(dirname(target), `.${basename(target)}.restore-`));
  try {
    validateArchiveEntries(archive);
    runTar(["-xzf", archive, "-C", stage, "--no-same-owner", "--no-same-permissions"]);
    const manifest = readManifest(stage);
    verifyExtracted(stage, manifest);
    return {
      stage,
      attachments: join(stage, ATTACHMENTS),
      destination: target,
      fileCount: manifest.fileCount,
      totalBytes: manifest.totalBytes,
    };
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

function chmodTree(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`restored attachments contain a symlink: ${path}`);
    if (entry.isDirectory()) {
      chmodSync(path, 0o700);
      chmodTree(path);
    } else if (entry.isFile()) {
      chmodSync(path, 0o600);
    } else {
      throw new Error(`restored attachments contain a special file: ${path}`);
    }
  }
}

/**
 * Swaps the validated tree into place, keeping the previous directory as a
 * timestamped safety copy. The caller owns cleanup of `prepared.stage`.
 */
export function installAttachments(prepared: PreparedAttachmentRestore): string | null {
  let safety: string | null = null;
  if (existsSync(prepared.destination)) {
    const base = `${prepared.destination}.pre-restore-${new Date()
      .toISOString()
      .replace(/[:.]/g, "-")}`;
    safety = base;
    for (let suffix = 1; existsSync(safety); suffix += 1) safety = `${base}-${suffix}`;
    renameSync(prepared.destination, safety);
  }
  try {
    chmodTree(prepared.attachments);
    chmodSync(prepared.attachments, 0o700);
    renameSync(prepared.attachments, prepared.destination);
  } catch (error) {
    if (safety) {
      rmSync(prepared.destination, { recursive: true, force: true });
      renameSync(safety, prepared.destination);
    }
    throw error;
  }
  return safety;
}

export function discardPreparedRestore(prepared: PreparedAttachmentRestore): void {
  rmSync(prepared.stage, { recursive: true, force: true });
}

/** Sibling archive name used by backup and auto-discovered by restore. */
export function attachmentsArchiveFor(databaseBackup: string): string {
  const plain = databaseBackup.replace(/\.enc$/i, "");
  const match = /\.(db|dump)$/i.exec(plain);
  if (!match) return `${plain}-attachments.tar.gz`;
  return `${plain.slice(0, -match[0].length)}-attachments.tar.gz`;
}

/** Validates an attachment archive without installing it. */
export function verifyAttachmentsArchive(archive: string): { fileCount: number; totalBytes: number } {
  const stage = mkdtempSync(join(tmpdir(), "moonlight-attachments-verify-"));
  try {
    validateArchiveEntries(archive);
    runTar(["-xzf", archive, "-C", stage, "--no-same-owner", "--no-same-permissions"]);
    const manifest = readManifest(stage);
    verifyExtracted(stage, manifest);
    return { fileCount: manifest.fileCount, totalBytes: manifest.totalBytes };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
