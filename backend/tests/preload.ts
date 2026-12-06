/**
 * Runs before the test files import application modules. Prisma reads
 * DATABASE_URL when its client is constructed, so this must happen before any
 * route or service import can pull in the client.
 *
 * SQLite gets a throwaway database per test process. PostgreSQL gets a
 * throwaway schema per test process, so isolated files can run in parallel
 * without sharing rows. Both are built from the committed migrations.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type PreparedDatabase =
  | { provider: "sqlite"; dbPath: string; tempDir: string }
  | { provider: "postgresql"; tempDir: string; databaseName: string };

const globalStore = globalThis as typeof globalThis & { __moonlightTestDb?: PreparedDatabase };
// Customer webhook SSRF protection blocks loopback in production. The fixture
// receivers run on 127.0.0.1, so tests opt in to loopback only.
process.env.ALLOW_LOOPBACK_WEBHOOKS = "1";
const root = join(import.meta.dir, "..", "..");
const configuredProvider = (process.env.DATABASE_PROVIDER ?? "").trim().toLowerCase();
const isPostgres =
  configuredProvider === "postgres" ||
  configuredProvider === "postgresql" ||
  (!configuredProvider && /^postgres(ql)?:\/\//i.test(process.env.DATABASE_URL ?? ""));

async function runPrisma(args: string[], databaseUrl: string): Promise<void> {
  const proc = Bun.spawn([process.execPath, "scripts/prisma-cli.ts", ...args], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DATABASE_PROVIDER: "postgresql",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) throw new Error(`Test database setup failed: ${stderr}`);
}

function withDatabase(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  url.searchParams.set("schema", "public");
  url.searchParams.set("connection_limit", "5");
  return url.toString();
}

if (!globalStore.__moonlightTestDb) {
  const tempDir = mkdtempSync(join(tmpdir(), "moonlight-tests-"));

  if (isPostgres) {
    const baseUrl = process.env.DATABASE_URL;
    if (!baseUrl || !/^postgres(ql)?:\/\//i.test(baseUrl)) {
      throw new Error("PostgreSQL tests require a postgresql:// DATABASE_URL.");
    }
    const databaseName = `moonlight_test_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
    const createFile = join(tempDir, "create-database.sql");
    writeFileSync(createFile, `CREATE DATABASE "${databaseName}";\n`);
    await runPrisma(["db", "execute", "--url", baseUrl, "--file", createFile], baseUrl);

    const testUrl = withDatabase(baseUrl, databaseName);
    await runPrisma(
      ["migrate", "deploy", "--schema", "backend/prisma/postgresql/schema.prisma"],
      testUrl,
    );

    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_PROVIDER = "postgresql";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.NODE_ENV = "development";
    process.env.API_PORT = "0";
    globalStore.__moonlightTestDb = { provider: "postgresql", tempDir, databaseName };

    process.on("exit", () => {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* already cleaned up */
      }
    });
  } else {
    const dbPath = join(tempDir, "test.db");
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
    if (exitCode !== 0) {
      rmSync(tempDir, { recursive: true, force: true });
      throw new Error(`Could not migrate the test database: ${stderr}`);
    }

    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.DATABASE_PROVIDER = "sqlite";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.NODE_ENV = "development";
    process.env.API_PORT = "0";
    globalStore.__moonlightTestDb = { provider: "sqlite", dbPath, tempDir };
    process.on("exit", () => {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* already cleaned up */
      }
    });
  }
}
