/**
 * Desktop sidecar entrypoint.
 *
 * Electron launches this compiled executable with a loopback-only port and a
 * database in the OS application-data directory. The parent sends the auth
 * secret and a per-launch local API token over stdin instead of exposing them
 * in the process environment, then uses the same channel for graceful shutdown.
 */
import { createInterface } from "node:readline";

type InitMessage = { type: "init"; secret?: unknown; accessToken?: unknown };

const input = createInterface({ input: process.stdin });
const init = await new Promise<InitMessage>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Desktop initialization timed out.")), 20_000);
  input.once("line", (line) => {
    clearTimeout(timer);
    try {
      const message = JSON.parse(line) as InitMessage;
      if (message.type !== "init") throw new Error("The first desktop control message must be init.");
      resolve(message);
    } catch (error) {
      reject(error instanceof Error ? error : new Error("Invalid desktop init message."));
    }
  });
  input.once("close", () => {
    clearTimeout(timer);
    reject(new Error("Desktop parent closed stdin before initialization."));
  });
});

if (typeof init.secret !== "string" || init.secret.length < 32) {
  throw new Error("Desktop initialization did not include a valid auth secret.");
}
if (typeof init.accessToken !== "string" || init.accessToken.length < 32) {
  throw new Error("Desktop initialization did not include a valid local access token.");
}
process.env.BETTER_AUTH_SECRET = init.secret;
process.env.DESKTOP_ACCESS_TOKEN = init.accessToken;

const { ensureAuthSecret } = await import("./lib/authSecret");
ensureAuthSecret();

const { startServer } = await import("./server");
const server = await startServer();

let shuttingDown = false;

async function shutdown(reason: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[desktop] ${reason} — shutting down`);
  try {
    server.stop(true);
    const { prisma } = await import("./lib/prisma");
    await prisma.$disconnect();
    process.exit(0);
  } catch (error) {
    console.error("[desktop] shutdown failed", error);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
input.on("line", (line) => {
  if (!line.trim()) return;
  try {
    if (JSON.parse(line).type === "shutdown") void shutdown("parent request");
  } catch {
    // Control input is newline-delimited JSON; ignore partial or malformed lines.
  }
});
// If Electron crashes, its end of the pipe closes and the server exits rather
// than becoming an orphan holding the database open.
input.on("close", () => void shutdown("parent closed stdin"));
