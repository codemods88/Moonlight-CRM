/**
 * Boots an isolated demo API + Vite server for Playwright.
 * The tracked dev.db is copied to a disposable e2e.db so tests can mutate freely.
 */
import { copyFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const e2eDb = join(root, "backend", "prisma", "e2e.db");
const sourceDb = join(root, "backend", "prisma", "dev.db");

copyFileSync(sourceDb, e2eDb);
for (const suffix of ["-wal", "-shm"]) rmSync(`${e2eDb}${suffix}`, { force: true });

const env = {
  ...process.env,
  DATABASE_URL: `file:${e2eDb}`,
  API_PORT: "8787",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  NODE_ENV: "development",
};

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
