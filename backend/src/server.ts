import { Hono } from "hono";
import { prisma, prismaUnscoped } from "./lib/prisma";
import { handleRouteError } from "./lib/http";
import { handleAuthRequest } from "./lib/authHandler";
import api from "./routes";
import { startSequenceScheduler } from "./services/sequenceScheduler";
import { startMailboxScheduler } from "./services/mailboxSync";
import { startOutboxScheduler } from "./services/outboxScheduler";
import { startBackupScheduler } from "./services/instanceBackups";
import { startAuditAnchorScheduler } from "./services/auditAnchors";
import { startAutomationScheduler } from "./services/automationRuntime";
import { startRealtimeFanout } from "./lib/events";
import { activeSchemaPath } from "./lib/database";
import { logger } from "./lib/logger";
import { rateLimit } from "./lib/rateLimit";
import { requestLogPath } from "./lib/requestLog";
import { emailVerificationWarnings, productionBootstrapError } from "./lib/emailVerification";

function withPortalPageHeaders(response: Response, path: string): Response {
  if (!path.startsWith("/portal/")) return response;
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}

/** Production serves the built frontend from dist; tests can point at a temp fixture. */
function frontendDistRoot(): string {
  return process.env.MOONLIGHT_STATIC_DIR ?? `${process.cwd()}/dist`;
}

async function ensureSchema() {
  try {
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Pipeline" LIMIT 1');
    return;
  } catch {
    console.log("[db] schema missing — applying Prisma migrations");
    const proc = Bun.spawn(["bunx", "prisma", "migrate", "deploy", "--schema", activeSchemaPath()], {
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error("Could not apply database migrations.");
  }
}

export async function startServer() {
  await ensureSchema();

  const workspaceCount = await prismaUnscoped.workspace.count();
  const bootstrapError = productionBootstrapError(workspaceCount);
  if (bootstrapError) throw new Error(bootstrapError);

  const setupWarnings = emailVerificationWarnings(workspaceCount);
  for (const warning of setupWarnings) {
    logger.warn("setup.warning", {
      code: warning.code,
      title: warning.title,
      detail: warning.message,
      action: warning.action,
    });
  }

  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    // Public portal routes set no-referrer so their bearer token never leaks.
    if (!c.res.headers.has("Referrer-Policy")) {
      c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    }
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    if (
      process.env.NODE_ENV === "production" ||
      c.req.header("x-forwarded-proto") === "https"
    ) {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (process.env.NODE_ENV === "production") {
      c.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
    }
  });

  app.use("/api/*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && !c.req.path.startsWith("/api/auth/")) {
      const origin = c.req.header("origin");
      const site = c.req.header("sec-fetch-site");
      const allowed = new Set(
        [
          process.env.APP_ORIGIN,
          process.env.BETTER_AUTH_URL,
          ...(process.env.TRUSTED_ORIGINS ?? "").split(","),
        ]
          .map((value) => value?.trim().replace(/\/+$/, ""))
          .filter((value): value is string => Boolean(value)),
      );
      const host = c.req.header("host");
      if (host) {
        // A TLS-terminating proxy may forward the public Host without an
        // x-forwarded-proto header. Both schemes for that same host are safe.
        allowed.add(`http://${host}`);
        allowed.add(`https://${host}`);
      }
      if (site === "cross-site" || (origin && !allowed.has(origin.replace(/\/+$/, "")))) {
        return c.json({ error: "Request origin is not allowed." }, 403);
      }
      // Cookie-authenticated mutations also need a header a cross-site form
      // cannot set. Bearer API keys are not ambient credentials and are exempt.
      const bearer = c.req.header("authorization")?.trim() ?? "";
      if (!bearer.startsWith("Bearer mk_") && c.req.header("x-moonlight-csrf") !== "1") {
        return c.json(
          { error: "This request is missing its CSRF protection header.", code: "CSRF_REQUIRED" },
          403,
        );
      }
    }
    await next();
  });

  app.use("*", async (c, next) => {
    const supplied = c.req.header("x-request-id");
    const requestId =
      supplied && /^[A-Za-z0-9._:-]{1,128}$/.test(supplied) ? supplied : crypto.randomUUID();
    const vars = c as unknown as {
      set: (key: string, value: unknown) => void;
      get: (key: string) => unknown;
    };
    vars.set("requestId", requestId);
    const started = performance.now();
    let status = 500;
    try {
      await next();
      status = c.res.status;
    } finally {
      const durationMs = Math.round(performance.now() - started);
      c.header("X-Request-Id", requestId);
      const sessionUser = vars.get("sessionUser") as
        | { user?: { id?: string; workspaceId?: string | null; role?: string } }
        | null;
      const apiKey = vars.get("apiKey") as { id?: string } | null;
      const fields = {
        requestId,
        method: c.req.method,
        path: requestLogPath(c.req.path),
        status,
        durationMs,
        userId: sessionUser?.user?.id,
        workspaceId: sessionUser?.user?.workspaceId ?? undefined,
        role: sessionUser?.user?.role,
        apiKeyId: apiKey?.id,
      };
      if (status >= 500) logger.error("http.request", fields);
      else if (status >= 400) logger.warn("http.request", fields);
      else logger.info("http.request", fields);
    }
  });

  // Sensitive unauthenticated or credential-handling routes get a local burst
  // limit in addition to Better Auth's own limits. Deployments behind more than
  // one replica should also enforce a limit at the proxy.
  app.use("/api/account/reset-password", rateLimit("reset-password", 10, 60_000));
  app.use("/api/account/sessions", rateLimit("session-admin", 60, 60_000));
  app.use("/api/account/sessions/*", rateLimit("session-admin", 60, 60_000));
  app.use("/api/workspaces", rateLimit("workspace-create", 10, 60_000));
  app.use("/api/settings/test-email", rateLimit("settings-test-email", 5, 15 * 60_000));
  app.use("/api/ai/*", rateLimit("ai-copilot", 30, 60_000));
  app.use("/api/workspaces/accept", rateLimit("invite-accept", 20, 60_000));
  app.use("/api/workspaces/invite", rateLimit("invite-preview", 60, 60_000));
  app.use("/api/workspaces/invite/*", rateLimit("invite-preview", 60, 60_000));
  app.use("/api/api-keys", rateLimit("api-key-create", 30, 60_000));
  app.use("/api/api-keys/*", rateLimit("api-key-admin", 60, 60_000));
  app.use("/api/service-accounts", rateLimit("service-account-create", 30, 60_000));
  app.use("/api/service-accounts/*", rateLimit("service-account-admin", 60, 60_000));
  app.use("/api/metrics", rateLimit("metrics", 120, 60_000));
  app.use("/api/auth/send-verification-email", rateLimit("verify-email", 5, 15 * 60_000));
  app.use("/api/portal/*", rateLimit("public-portal", 120, 60_000));

  app.get("/api/health", async (c) => {
    try {
      await prisma.$queryRawUnsafe("SELECT 1");
      return c.json({ ok: true, app: "Moonlight CRM", db: "ok" });
    } catch (error) {
      console.error("[health] database check failed", error);
      return c.json({ ok: false, app: "Moonlight CRM", db: "down" }, 503);
    }
  });

  app.on(["GET", "POST"], "/api/auth/*", (c) => handleAuthRequest(c));

  app.route("/api", api);

  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: "Not found" }, 404);
    let requested = c.req.path === "/" ? "/index.html" : c.req.path;
    try {
      requested = decodeURIComponent(requested);
    } catch {
      return c.json({ error: "Not found" }, 404);
    }
    if (requested.includes("..") || requested.includes("\\") || requested.includes("\0")) {
      return c.json({ error: "Not found" }, 404);
    }
    const root = frontendDistRoot();
    const candidate = Bun.file(`${root}${requested}`);
    if (await candidate.exists()) return withPortalPageHeaders(new Response(candidate), c.req.path);
    const index = Bun.file(`${root}/index.html`);
    if (await index.exists()) return withPortalPageHeaders(new Response(index), c.req.path);
    return c.json({ error: "Not found" }, 404);
  });

  app.notFound((c) => c.json({ error: "Not found" }, 404));
  app.onError((error, c) => handleRouteError(c, error));

  const port = Number(process.env.API_PORT ?? 8787);
  const server = Bun.serve({
    port,
    hostname: "0.0.0.0",
    fetch: app.fetch,
    maxRequestBodySize: 32 * 1024 * 1024,
  });
  startSequenceScheduler();
  startMailboxScheduler();
  startOutboxScheduler();
  startBackupScheduler();
  startAuditAnchorScheduler();
  startAutomationScheduler();
  startRealtimeFanout();
  console.log(`[api] Moonlight CRM API listening on http://0.0.0.0:${port}`);
  return server;
}
