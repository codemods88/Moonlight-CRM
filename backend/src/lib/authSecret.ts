import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { backendDir } from "./env";

const envFile = path.join(backendDir, ".env");
const lockFile = path.join(backendDir, ".auth-secret.lock");
const MIN_SECRET_LENGTH = 32;

const PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-long-random-secret",
  "replace-with-a-32-character-secret",
  "change-me",
]);

function isValidSecret(value: string | undefined | null): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= MIN_SECRET_LENGTH &&
    !PLACEHOLDER_SECRETS.has(value.trim().toLowerCase())
  );
}

function readEnvFile(): Record<string, string> {
  try {
    const raw = fs.readFileSync(envFile, "utf8");
    const result: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      result[match[1]] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function writeSecret(secret: string) {
  const existing = readEnvFile();
  existing.BETTER_AUTH_SECRET = secret;
  if (!existing.DATABASE_URL) existing.DATABASE_URL = "file:./dev.db";
  if (!existing.BETTER_AUTH_URL) existing.BETTER_AUTH_URL = "http://localhost:3000";
  const contents =
    Object.entries(existing)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join("\n") + "\n";
  fs.writeFileSync(envFile, contents, { mode: 0o600 });
  try {
    fs.chmodSync(envFile, 0o600);
  } catch {
    /* best effort on platforms without chmod */
  }
}

function sleep(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* tiny synchronous wait; startup only */
  }
}

/**
 * Guarantees BETTER_AUTH_SECRET exists before Better Auth is initialized.
 * - reuses a valid process env value
 * - otherwise reuses backend/.env
 * - otherwise generates 32 random bytes (base64) and persists them
 *
 * Concurrent startups are serialized through a lock file so two processes can
 * never write different secrets.
 */
export function ensureAuthSecret(): string {
  if (isValidSecret(process.env.BETTER_AUTH_SECRET)) {
    return process.env.BETTER_AUTH_SECRET;
  }

  const fromFile = readEnvFile().BETTER_AUTH_SECRET;
  if (isValidSecret(fromFile)) {
    process.env.BETTER_AUTH_SECRET = fromFile;
    return fromFile;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "BETTER_AUTH_SECRET must be set to at least 32 characters in production. " +
        "Set it in the environment before starting the server.",
    );
  }

  fs.mkdirSync(backendDir, { recursive: true });

  let lockHandle: number | undefined;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      lockHandle = fs.openSync(lockFile, "wx");
      break;
    } catch {
      // Another process is generating the secret; wait for it to finish.
      sleep(100);
      const competitor = readEnvFile().BETTER_AUTH_SECRET;
      if (isValidSecret(competitor)) {
        process.env.BETTER_AUTH_SECRET = competitor;
        return competitor;
      }
    }
  }

  if (lockHandle === undefined) {
    throw new Error(
      "BETTER_AUTH_SECRET is missing and the secret lock could not be acquired. " +
        "Set BETTER_AUTH_SECRET in backend/.env and restart.",
    );
  }

  try {
    // Re-check inside the lock: a competing process may have finished first.
    const current = readEnvFile().BETTER_AUTH_SECRET;
    if (isValidSecret(current)) {
      process.env.BETTER_AUTH_SECRET = current;
      return current;
    }

    const secret = crypto.randomBytes(32).toString("base64");
    try {
      writeSecret(secret);
    } catch (error) {
      throw new Error(
        `Unable to persist BETTER_AUTH_SECRET to backend/.env: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
    process.env.BETTER_AUTH_SECRET = secret;
    return secret;
  } finally {
    try {
      fs.closeSync(lockHandle);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(lockFile);
    } catch {
      /* ignore */
    }
  }
}
