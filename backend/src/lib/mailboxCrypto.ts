import crypto from "node:crypto";

/**
 * Mailbox passwords are stored separately from the Better Auth reset-link
 * ciphertext. A dedicated key is preferred in production; deriving from the
 * app secret keeps existing single-secret deployments working.
 */
function mailboxKey(): Buffer {
  const secret = process.env.MAILBOX_ENCRYPTION_KEY ?? process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("MAILBOX_ENCRYPTION_KEY or BETTER_AUTH_SECRET is required.");
  return crypto.createHash("sha256").update(`${secret}:moonlight-mailbox-v1`).digest();
}

export function encryptMailboxPassword(password: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", mailboxKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptMailboxPassword(payload: string): string {
  const [version, ivValue, tagValue, ciphertextValue] = payload.split(".");
  if (version !== "v1" || !ivValue || !tagValue || ciphertextValue === undefined) {
    throw new Error("Unknown mailbox credential format.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", mailboxKey(), Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
