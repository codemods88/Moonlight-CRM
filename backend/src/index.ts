import { ensureAuthSecret } from "./lib/authSecret";
import { errorFields, logger } from "./lib/logger";

// The secret must exist before Better Auth (and anything importing it) loads.
ensureAuthSecret();

function fatal(code: string, error: unknown): void {
  logger.error("process.fatal", { errorCode: code, ...errorFields(error) });
  process.exit(1);
}

process.on("uncaughtException", (error) => fatal("PROCESS_UNCAUGHT_EXCEPTION", error));
process.on("unhandledRejection", (reason) => fatal("PROCESS_UNHANDLED_REJECTION", reason));

const { startServer } = await import("./server");
let server: Awaited<ReturnType<typeof startServer>>;
try {
  server = await startServer();
} catch (error) {
  fatal("PROCESS_STARTUP_FAILED", error);
  throw error;
}

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received — shutting down`);

  // Never let a stuck connection keep the process alive indefinitely.
  const forced = setTimeout(() => {
    console.error("[api] shutdown timed out — forcing exit");
    process.exit(1);
  }, 10_000);
  forced.unref?.();

  try {
    server.stop(true);
    const { prisma } = await import("./lib/prisma");
    await prisma.$disconnect();
    clearTimeout(forced);
    console.log("[api] shutdown complete");
    process.exit(0);
  } catch (error) {
    clearTimeout(forced);
    console.error("[api] shutdown failed", error);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
