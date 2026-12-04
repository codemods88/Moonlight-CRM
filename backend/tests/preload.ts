/**
 * Runs before the test files import application modules. Prisma reads
 * DATABASE_URL when its client is constructed, so this must happen before any
 * route or service import can pull in the client. Each isolated test process
 * gets its own database created from the committed migrations.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type PreparedDatabase = { dbPath: string; tempDir: string };
const globalStore = globalThis as typeof globalThis & { __moonlightTestDb?: PreparedDatabase };

if (!globalStore.__moonlightTestDb) {
  const tempDir = mkdtempSync(join(tmpdir(), "moonlight-tests-"));
  const dbPath = join(tempDir, "test.db");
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
  if (exitCode !== 0) {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`Could not migrate the test database: ${stderr}`);
  }

  process.env.DATABASE_URL = `file:${dbPath}`;
  process.env.DATABASE_PROVIDER = "sqlite";
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  process.env.NODE_ENV = "development";
  process.env.API_PORT = "0";
  globalStore.__moonlightTestDb = { dbPath, tempDir };
  process.on("exit", () => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* already cleaned up */
    }
  });
}
