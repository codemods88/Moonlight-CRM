import { Hono } from "hono";
import { logger } from "hono/logger";
import { auth } from "./lib/auth";
import { prisma } from "./lib/prisma";
import { handleRouteError } from "./lib/http";
import api from "./routes";
import { seedIfEmpty } from "./seed";
import { scheduleDateShift, shiftSeedDates } from "./services/dateShift";

async function ensureSchema() {
  try {
    await prisma.$queryRawUnsafe("SELECT 1 FROM Pipeline LIMIT 1");
    return;
  } catch {
    console.log("[db] schema missing — applying Prisma migrations");
    const proc = Bun.spawn(["bunx", "prisma", "migrate", "deploy", "--schema", "backend/prisma/schema.prisma"], {
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error("Could not apply database migrations.");
  }
}

export async function startServer() {
  await ensureSchema();

  const seeded = await seedIfEmpty();
  if (seeded) {
    console.log(
      `[seed] created demo portal with ${seeded.counts.contacts} contacts, ${seeded.counts.deals} deals, ${seeded.counts.activities} activities`,
    );
  }
  const shift = await shiftSeedDates();
  if (shift.days > 0) {
    console.log(`[seed] shifted demo dates by ${shift.days} day(s)`);
  }
  scheduleDateShift();

  const app = new Hono();
  app.use("*", logger());

  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.route("/api", api);

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => handleRouteError(c, error));

  const port = Number(process.env.API_PORT ?? 8787);
  const server = Bun.serve({
    port,
    hostname: "0.0.0.0",
    fetch: app.fetch,
    maxRequestBodySize: 32 * 1024 * 1024,
  });
  console.log(`[api] Moonlight CRM API listening on http://0.0.0.0:${port}`);
  return server;
}
