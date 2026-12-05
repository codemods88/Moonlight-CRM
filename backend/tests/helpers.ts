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
