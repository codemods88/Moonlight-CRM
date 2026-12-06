import crypto from "node:crypto";

/**
 * Workspace secrets use their own key domain so they can be rotated separately
 * from mailbox credentials and session tokens. Version 1 records a short key id
 * so a deployment can keep the previous key while rows are re-encrypted.
 */
function currentSecret(): string {
  const configured = process.env.WORKSPACE_SECRET_KEY?.trim();
  if (configured !== undefined && configured.length < 32) {
    throw new Error("WORKSPACE_SECRET_KEY must be at least 32 characters of high-entropy secret.");
  }
  const secret = configured || process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("WORKSPACE_SECRET_KEY or BETTER_AUTH_SECRET is required.");
  return secret;
}

function secrets(): string[] {
  const values = [currentSecret()];
  const previous = process.env.WORKSPACE_SECRET_KEY_PREVIOUS?.trim();
  if (previous && !values.includes(previous)) values.push(previous);
  return values;
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(`${secret}:moonlight-workspace-secret:v1`).digest();
}

function keyId(key: Buffer): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function encryptWith(secret: string, plaintext: string): string {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    "v1",
    keyId(key),
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptWith(secret: string, ivValue: string, tagValue: string, ciphertextValue: string): string {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveKey(secret),
    Buffer.from(ivValue, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function encryptWorkspaceSecret(value: string): string {
  return encryptWith(currentSecret(), value);
}

export function decryptWorkspaceSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts[0] !== "v1" || parts.length !== 5 || !parts[1] || !parts[2] || !parts[3] || parts[4] === undefined) {
    throw new Error("Unknown workspace secret format.");
  }
  for (const secret of secrets()) {
    if (keyId(deriveKey(secret)) !== parts[1]) continue;
    try {
      return decryptWith(secret, parts[2], parts[3], parts[4]);
    } catch {
      // Try the next configured key; only the last failure is reported.
    }
  }
  throw new Error("Workspace secret could not be decrypted with the configured keys.");
}

/** True when a stored payload is not encrypted with the current key. */
export function needsWorkspaceSecretReencryption(payload: string): boolean {
  const [version, id] = payload.split(".");
  if (version !== "v1" || !id) return true;
  return id !== keyId(deriveKey(currentSecret()));
}
