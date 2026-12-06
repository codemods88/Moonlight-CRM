/**
 * Boots an isolated demo API + Vite server for Playwright. A disposable e2e.db
 * is created from the committed migrations, so local data cannot leak into E2E.
 */
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const e2eDb = join(root, "backend", "prisma", "e2e.db");

for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${e2eDb}${suffix}`, { force: true });
const migrate = Bun.spawn(
  [process.execPath, "scripts/prisma-cli.ts", "migrate", "deploy", "--schema", "backend/prisma/schema.prisma"],
  {
    cwd: root,
    env: { ...process.env, DATABASE_URL: `file:${e2eDb}` },
    stdout: "inherit",
    stderr: "inherit",
  },
);
const migrateCode = await migrate.exited;
if (migrateCode !== 0) {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${e2eDb}${suffix}`, { force: true });
  process.exit(migrateCode ?? 1);
}

const env = {
  ...process.env,
  DATABASE_URL: `file:${e2eDb}`,
  DATABASE_PROVIDER: "sqlite",
  API_PORT: "8787",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  NODE_ENV: "development",
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "e2e-secret-e2e-secret-e2e-secret-1234",
  // The shared E2E fixture seeds a demo workspace, so the first-workspace
  // bootstrap path cannot apply. Use the explicit unsafe opt-out for these
  // browser flows; the bootstrap policy is covered by backend/tests/bootstrap.
  REQUIRE_EMAIL_VERIFICATION: "false",
  // Playwright webhook fixtures listen on loopback. Outbound URL validation
  // still blocks private ranges; only tests opt in to loopback destinations.
  ALLOW_LOOPBACK_WEBHOOKS: "1",
};

// E2E runs against an explicit deterministic fixture; the app itself ships empty.
process.env.DATABASE_URL = env.DATABASE_URL;
process.env.DATABASE_PROVIDER = "sqlite";
const { seedDatabase } = await import("../backend/src/seed");
await seedDatabase({ reset: true });

const api = Bun.spawn(["bun", "backend/src/index.ts"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env,
});
const web = Bun.spawn(["bunx", "vite", "--host", "0.0.0.0", "--port", "3000"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env,
});

let stopping = false;
const cleanup = () => {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${e2eDb}${suffix}`, { force: true });
};
const shutdown = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  try {
    api.kill();
  } catch {
    /* already stopped */
  }
  try {
    web.kill();
  } catch {
    /* already stopped */
  }
  const forceKill = setTimeout(() => {
    try {
      api.kill("SIGKILL");
    } catch {
      /* already stopped */
    }
    try {
      web.kill("SIGKILL");
    } catch {
      /* already stopped */
    }
  }, 2000);
  await Promise.race([
    Promise.all([api.exited, web.exited]),
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ]);
  clearTimeout(forceKill);
  cleanup();
  process.exit(code);
};

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
process.on("exit", cleanup);

const code = await Promise.race([api.exited, web.exited]);
await shutdown(code ?? 0);
