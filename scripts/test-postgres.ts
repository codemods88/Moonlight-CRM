/**
 * Runs the backend integration suite against PostgreSQL. Each test process
 * creates its own database through backend/tests/preload.ts, so this requires a
 * PostgreSQL DATABASE_URL and a PostgreSQL-generated Prisma client:
 *
 *   bun run test:postgres
 *
 * Files run one process each, a few at a time. Bun reuses isolation workers
 * across files, and a finished file's Prisma pool stays open in the worker for
 * the rest of the run; a full suite then exhausts the default 100 connections
 * on the CI Postgres. A short-lived process per file releases its connections
 * as soon as that file is done.
 */
import { loadBackendEnv } from "./load-env";

loadBackendEnv();
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  console.error("[test:postgres] Set DATABASE_URL to a postgresql:// database first.");
  process.exit(1);
}

const root = import.meta.dir + "/..";
const files = [...new Bun.Glob("backend/tests/**/*.test.ts").scanSync({ cwd: root })].sort();
if (files.length === 0) {
  console.error("[test:postgres] No backend test files found.");
  process.exit(1);
}

const configured = Number(process.env.TEST_POSTGRES_CONCURRENCY ?? "");
// Four files at a time is I/O bound rather than CPU bound, and 4 x (app pool +
// migration) stays far below the CI Postgres default of 100 connections.
const concurrency = Number.isFinite(configured) && configured > 0 ? configured : 4;

let next = 0;
const failures: string[] = [];
async function worker(): Promise<void> {
  while (next < files.length) {
    const file = files[next++];
    const proc = Bun.spawn([process.execPath, "test", "--timeout", "120000", file], {
      cwd: root,
      env: { ...process.env, DATABASE_PROVIDER: "postgresql" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    process.stdout.write(`\n${file}\n${stdout}${stderr}`);
    if (exitCode !== 0) failures.push(file);
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
if (failures.length > 0) {
  console.error(`\n[test:postgres] ${failures.length}/${files.length} files failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log(`\n[test:postgres] ${files.length}/${files.length} files passed.`);
