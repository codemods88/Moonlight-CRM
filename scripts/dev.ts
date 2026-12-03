/**
 * Development runner: starts the Hono API and the Vite dev server together.
 * Both inherit the terminal, so output is visible in one place.
 */
const api = Bun.spawn(["bun", "backend/src/index.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env },
});

const web = Bun.spawn(["bunx", "vite"], {
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env },
});

const shutdown = () => {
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
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const code = await Promise.race([api.exited, web.exited]);
shutdown();
process.exit(code ?? 0);
