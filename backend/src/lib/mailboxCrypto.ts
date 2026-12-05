import crypto from "node:crypto";

/**
 * Mailbox secrets use their own envelope so they can be rotated separately
 * from the session secret. Version 2 records a short key id, which lets a
 * deployment keep the previous key configured while every row is re-encrypted.
 * Version 1 payloads (the original format) still decrypt with the current or
 * previous secret.
 */
function currentSecret(): string {
  const configured = process.env.MAILBOX_ENCRYPTION_KEY;
  if (configured !== undefined && configured.trim().length < 32) {
    throw new Error("MAILBOX_ENCRYPTION_KEY must be at least 32 characters of high-entropy secret.");
  }
  const secret = configured ?? process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("MAILBOX_ENCRYPTION_KEY or BETTER_AUTH_SECRET is required.");
  return secret;
}

function secrets(): string[] {
  const values = [currentSecret()];
  const previous = process.env.MAILBOX_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (previous && !values.includes(previous)) values.push(previous);
  return values;
}

function deriveKey(secret: string, version: "v1" | "v2"): Buffer {
  return crypto.createHash("sha256").update(`${secret}:moonlight-mailbox-${version}`).digest();
}

function keyId(key: Buffer): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function encryptWith(secret: string, plaintext: string): string {
  const key = deriveKey(secret, "v2");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    "v2",
    keyId(key),
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptWith(secret: string, version: "v1" | "v2", ivValue: string, tagValue: string, ciphertextValue: string) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveKey(secret, version),
    Buffer.from(ivValue, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function encryptMailboxSecret(value: string): string {
  return encryptWith(currentSecret(), value);
}

export function decryptMailboxSecret(payload: string): string {
  const parts = payload.split(".");
  const candidates = secrets();
  const attempts: { version: "v1" | "v2"; id?: string; iv: string; tag: string; ciphertext: string }[] = [];
  if (parts[0] === "v2" && parts.length === 5) {
    attempts.push({ version: "v2", id: parts[1], iv: parts[2], tag: parts[3], ciphertext: parts[4] });
  } else if (parts[0] === "v1" && parts.length === 4) {
    attempts.push({ version: "v1", iv: parts[1], tag: parts[2], ciphertext: parts[3] });
  } else if (parts[0] === "v1" && parts.length === 5 && parts[4] !== undefined) {
    // Tolerate a key id on an otherwise v1 payload.
    attempts.push({ version: "v1", id: parts[1], iv: parts[2], tag: parts[3], ciphertext: parts[4] });
  }
  const attempt = attempts[0];
  if (!attempt || attempt.ciphertext === undefined) throw new Error("Unknown mailbox credential format.");
  for (const secret of candidates) {
    if (attempt.version === "v2" && attempt.id && keyId(deriveKey(secret, "v2")) !== attempt.id) continue;
    try {
      return decryptWith(secret, attempt.version, attempt.iv, attempt.tag, attempt.ciphertext);
    } catch {
      // Try the next configured key; only the last failure is reported.
    }
  }
  throw new Error("Mailbox credentials could not be decrypted with the configured keys.");
}

/** True when a stored payload is not encrypted with the current key. */
export function needsMailboxReencryption(payload: string): boolean {
  const [version, id] = payload.split(".");
  if (version !== "v2" || !id) return true;
  return id !== keyId(deriveKey(currentSecret(), "v2"));
}

/** Re-encrypts a payload under the current key, or returns it unchanged. */
export function reencryptMailboxSecret(payload: string): { payload: string; rotated: boolean } {
  if (!needsMailboxReencryption(payload)) return { payload, rotated: false };
  return { payload: encryptMailboxSecret(decryptMailboxSecret(payload)), rotated: true };
}

export const encryptMailboxPassword = encryptMailboxSecret;
export const decryptMailboxPassword = decryptMailboxSecret;
