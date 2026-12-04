/**
 * Runs the backend integration suite against PostgreSQL. Each test process
 * creates its own schema through backend/tests/preload.ts, so this requires a
 * PostgreSQL DATABASE_URL and a PostgreSQL-generated Prisma client:
 *
 *   bun run test:postgres
 */
import { loadBackendEnv } from "./load-env";

loadBackendEnv();
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  console.error("[test:postgres] Set DATABASE_URL to a postgresql:// database first.");
  process.exit(1);
}

const proc = Bun.spawn(
  [process.execPath, "test", "--isolate", "--timeout", "60000", "backend/tests"],
  {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, DATABASE_PROVIDER: "postgresql" },
    stdout: "inherit",
    stderr: "inherit",
  },
);
process.exit(await proc.exited);
