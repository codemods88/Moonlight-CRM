import crypto from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureAuthSecret } from "../src/lib/authSecret";

type PreparedDatabase =
  | { provider: "sqlite"; dbPath: string; tempDir: string }
  | { provider: "postgresql"; tempDir: string; databaseName: string };

type TestServer = {
  url: string;
  dbPath: string;
  tempDir: string;
  stop: () => void;
};

let state: TestServer | null = null;

async function migrateTestDatabase(dbPath: string): Promise<void> {
  const root = join(import.meta.dir, "..", "..");
  const proc = Bun.spawn(
    [process.execPath, "scripts/prisma-cli.ts", "migrate", "deploy", "--schema", "backend/prisma/schema.prisma"],
    {
      cwd: root,
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) throw new Error(`Could not migrate the test database: ${stderr}`);
}

/**
 * Boots the real API against a throwaway database created from the committed
 * migrations and seeded explicitly with the deterministic test fixture. Local
 * development data and uncommitted browser workspaces cannot affect tests.
 */
export async function getTestServer(options: { seed?: boolean } = {}): Promise<TestServer> {
  if (state) return state;
  const prepared = (globalThis as typeof globalThis & { __moonlightTestDb?: PreparedDatabase }).__moonlightTestDb;
  const tempDir = prepared?.tempDir ?? mkdtempSync(join(tmpdir(), "moonlight-tests-"));
  const dbPath = prepared?.provider === "sqlite" ? prepared.dbPath : join(tempDir, "test.db");
  if (!prepared) await migrateTestDatabase(dbPath);

  if (prepared?.provider !== "postgresql") {
    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.DATABASE_PROVIDER = "sqlite";
  }
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  // Better Auth relaxes CSRF/origin checks under NODE_ENV=test; use the real behaviour.
  process.env.NODE_ENV = "development";
  process.env.API_PORT = "0";
  ensureAuthSecret();

  if (options.seed !== false) {
    const { seedDatabase } = await import("../src/seed");
    await seedDatabase({ reset: true });
  }

  const { startServer } = await import("../src/server");
  const server = await startServer();
  const url = `http://127.0.0.1:${server.port}`;

  state = { url, dbPath, tempDir, stop: () => server.stop(true) };
  process.on("exit", () => {
    try {
      state?.stop();
    } catch {
      /* server already stopped */
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* temp dir already removed */
    }
  });
  return state;
}

export const ORIGIN = "http://localhost:3000";

/** Test setup only: creates/joins workspace flows use verified accounts. */
export async function markEmailVerified(email: string): Promise<void> {
  const { prismaUnscoped } = await import("../src/lib/prisma");
  await prismaUnscoped.user.updateMany({ where: { email }, data: { emailVerified: true } });
}

export type Session = { cookie: string; userId: string; role: string; name: string };

export async function login(email: string, password = "hubspot-demo"): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Login failed for ${email}: ${response.status} ${await response.text()}`);
  const cookie = response.headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");
  const meResponse = await fetch(`${url}/api/me`, { headers: { Cookie: cookie } });
  const me = (await meResponse.json()) as { user: { id: string; role: string; name: string } };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

export async function request(
  session: Session | null,
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<Response> {
  const { url } = await getTestServer();
  const headers = new Headers(init.headers);
  headers.set("Origin", ORIGIN);
  if (!["GET", "HEAD", "OPTIONS"].includes((init.method ?? "GET").toUpperCase())) {
    headers.set("X-Moonlight-CSRF", "1");
  }
  if (session) headers.set("Cookie", session.cookie);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  return fetch(`${url}${path}`, { ...init, headers, body });
}

export async function apiJson<T>(session: Session | null, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const response = await request(session, path, init);
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

function base32Decode(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of value.replace(/=+$/g, "").toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) continue;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret: string): string {
  const counter = Math.floor(Date.now() / 30_000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const value =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(value % 1_000_000).padStart(6, "0");
}

function mergeSessionCookies(session: Session, response: Response): void {
  const cookies = new Map(
    session.cookie
      .split("; ")
      .filter(Boolean)
      .map((item) => {
        const separator = item.indexOf("=");
        return [item.slice(0, separator), item.slice(separator + 1)] as const;
      }),
  );
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";")[0];
    const separator = pair.indexOf("=");
    if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
  session.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

/** Completes mandatory TOTP enrollment for a test session. */
export async function enableMfa(session: Session, password: string): Promise<string> {
  const enabled = await request(session, "/api/auth/two-factor/enable", {
    method: "POST",
    json: { password, method: "totp" },
  });
  if (!enabled.ok) throw new Error(`MFA enrollment failed: ${enabled.status} ${await enabled.text()}`);
  mergeSessionCookies(session, enabled);
  const setup = (await enabled.json()) as { totpURI: string };
  const secret = new URL(setup.totpURI).searchParams.get("secret");
  if (!secret) throw new Error("MFA setup did not include a TOTP secret.");
  const verified = await request(session, "/api/auth/two-factor/verify-totp", {
    method: "POST",
    json: { code: totp(secret) },
  });
  if (!verified.ok) throw new Error(`MFA verification failed: ${verified.status} ${await verified.text()}`);
  mergeSessionCookies(session, verified);
  return secret;
}

export function filtersParam(filters: { field: string; op: string; value: string }[]): string {
  return encodeURIComponent(JSON.stringify(filters));
}

/** Copies the seeded test database and its WAL sidecars for direct SQL inspection. */
export function readOnlyCopy() {
  if (!state) throw new Error("Call getTestServer() before readOnlyCopy().");
  if (!state.dbPath) throw new Error("readOnlyCopy() is only available for SQLite tests.");
  const dir = mkdtempSync(join(tmpdir(), "moonlight-seed-"));
  const path = join(dir, "seed.db");
  copyFileSync(state.dbPath, path);
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(`${state.dbPath}${suffix}`)) copyFileSync(`${state.dbPath}${suffix}`, `${path}${suffix}`);
  }
  return { path, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
