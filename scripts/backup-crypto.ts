/**
 * Optional authenticated encryption for database and attachment backups.
 *
 * Format: "MOONLIGHT-BACKUP1" | 16-byte salt | 12-byte IV | ciphertext | 16-byte tag
 * AES-256-GCM key material is derived with scrypt from BACKUP_ENCRYPTION_KEY.
 * The magic header lets restore detect encrypted files without trusting the
 * filename.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const MAGIC = Buffer.from("MOONLIGHT-BACKUP1", "utf8");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES;

export function backupEncryptionKey(): string | null {
  const value = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!value) return null;
  if (value.length < 16) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be at least 16 characters.");
  }
  if (/replace|changeme|example/i.test(value)) {
    throw new Error("BACKUP_ENCRYPTION_KEY still contains a placeholder value.");
  }
  return value;
}

export function requireBackupEncryptionKey(): string {
  const key = backupEncryptionKey();
  if (!key) {
    throw new Error(
      "Backup encryption is enabled but BACKUP_ENCRYPTION_KEY is not set. " +
        "Set a stable key of at least 16 characters before enabling encrypted backups.",
    );
  }
  return key;
}

function derivedKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export function isEncryptedBackup(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const header = Buffer.alloc(MAGIC.length);
    const read = readSync(fd, header, 0, header.length, 0);
    return read === header.length && header.equals(MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Encrypts source into target atomically; the plaintext source is left alone. */
export async function encryptBackupFile(
  source: string,
  target: string,
  passphrase: string,
): Promise<void> {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = derivedKey(passphrase, salt);
  const temporary = `${target}.tmp-${process.pid}`;
  const output = createWriteStream(temporary, { mode: 0o600 });
  try {
    output.write(Buffer.concat([MAGIC, salt, iv]));
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    await pipeline(createReadStream(source), cipher, output, { end: false });
    await new Promise<void>((resolve, reject) => {
      output.once("error", reject);
      output.end(cipher.getAuthTag(), () => resolve());
    });
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
    chmodSync(target, 0o600);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Decrypts an encrypted backup to a new owner-only file and returns its path. */
export async function decryptBackupFile(
  source: string,
  target: string,
  passphrase: string,
): Promise<void> {
  if (!isEncryptedBackup(source)) {
    throw new Error(`${source} is not an encrypted Moonlight backup.`);
  }
  const size = statSync(source).size;
  if (size <= HEADER_BYTES + TAG_BYTES) throw new Error("encrypted backup is truncated.");

  const header = Buffer.alloc(HEADER_BYTES);
  const tag = Buffer.alloc(TAG_BYTES);
  const fd = openSync(source, "r");
  try {
    readSync(fd, header, 0, header.length, 0);
    readSync(fd, tag, 0, tag.length, size - TAG_BYTES);
  } finally {
    closeSync(fd);
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
  const iv = header.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", derivedKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);

  const temporary = `${target}.tmp-${process.pid}`;
  try {
    await pipeline(
      createReadStream(source, { start: HEADER_BYTES, end: size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(temporary, { mode: 0o600 }),
    );
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
    chmodSync(target, 0o600);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw new Error(
      "Could not decrypt the backup. Check that BACKUP_ENCRYPTION_KEY matches the key used to create it.",
      { cause: error },
    );
  }
}

/** Decrypts an encrypted file into a private temporary directory. */
export async function decryptBackupToTemporary(source: string): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "moonlight-backup-decrypt-"));
  const target = join(directory, "backup");
  try {
    await decryptBackupFile(source, target, requireBackupEncryptionKey());
    return target;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
