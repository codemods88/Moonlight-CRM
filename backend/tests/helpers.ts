import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureAuthSecret } from "../src/lib/authSecret";

type TestServer = {
  url: string;
  dbPath: string;
  tempDir: string;
  stop: () => void;
};

let state: TestServer | null = null;

/**
 * Boots the real API against a throwaway copy of the demo database.
 * The tracked dev.db is never opened for writing by the test suite.
 */
export async function getTestServer(): Promise<TestServer> {
  if (state) return state;
  const tempDir = mkdtempSync(join(tmpdir(), "moonlight-tests-"));
  const dbPath = join(tempDir, "test.db");
  copyFileSync(join(import.meta.dir, "..", "prisma", "dev.db"), dbPath);

  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  // Better Auth relaxes CSRF/origin checks under NODE_ENV=test; use the real behaviour.
  process.env.NODE_ENV = "development";
  process.env.API_PORT = "0";
  ensureAuthSecret();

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

/** Copies the demo database to a read-only temp location for direct SQL inspection. */
export function readOnlyCopy() {
  const dir = mkdtempSync(join(tmpdir(), "moonlight-seed-"));
  const path = join(dir, "seed.db");
  copyFileSync(join(import.meta.dir, "..", "prisma", "dev.db"), path);
  return { path, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
