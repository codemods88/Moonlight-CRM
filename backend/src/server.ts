import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { timingSafeEqual } from "node:crypto";
import { prisma, prismaUnscoped } from "./lib/prisma";
import { handleRouteError, jsonError } from "./lib/http";
import { handleAuthRequest } from "./lib/authHandler";
import api from "./routes";
import { startSequenceScheduler } from "./services/sequenceScheduler";
import { startMailboxScheduler } from "./services/mailboxSync";
import { startOutboxScheduler } from "./services/outboxScheduler";
import { startBackupScheduler } from "./services/instanceBackups";
import { startAuditAnchorScheduler } from "./services/auditAnchors";
import { startAutomationScheduler } from "./services/automationRuntime";
import { startRealtimeFanout } from "./lib/events";
import { startDesktopBridgeWorker } from "./services/desktopBridge";
import { activeSchemaPath } from "./lib/database";
import { logger } from "./lib/logger";
import { rateLimit } from "./lib/rateLimit";
import { requestLogPath } from "./lib/requestLog";
import { emailVerificationWarnings, productionBootstrapError } from "./lib/emailVerification";

/** Logs the AI provider shape at boot. No key, no body and no network call. */
function logAiConfig(): void {
  const baseUrl = process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1";
  let host = "invalid-url";
  let secure = false;
  try {
    const url = new URL(baseUrl);
    host = url.host;
    secure = url.protocol === "https:";
  } catch {
    /* reported below */
  }
  const model = process.env.AI_MODEL?.trim() || "gpt-4o-mini";
  if (host === "invalid-url") {
    logger.warn("ai.config_invalid_base_url", { model });
    return;
  }
  const configured = Boolean(process.env.OPENAI_API_KEY?.trim());
  if (configured && !secure) logger.warn("ai.config_insecure_base_url", { host, model });
  logger.info("ai.config", { configured, host, model });
}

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

  // The desktop sidecar is a loopback HTTP server, so another local process
  // could otherwise race the user to the open first-workspace bootstrap. The
  // Electron main process sets this per-launch HttpOnly cookie before loading
  // the app; only the health probe is exempt.
  app.use("/api/*", async (c, next) => {
    const expectedToken = process.env.DESKTOP_ACCESS_TOKEN;
    if (expectedToken && c.req.path !== "/api/health") {
      const supplied = Buffer.from(getCookie(c, "moonlight_desktop") ?? "");
      const expected = Buffer.from(expectedToken);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return jsonError(c, 401, "This API is available only inside the desktop application.", "UNAUTHORIZED");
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
      const errorCode = c.res.headers.get("x-error-code") ?? undefined;
      const fields = {
        requestId,
        method: c.req.method,
        path: requestLogPath(c.req.path),
        status,
        errorCode,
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

  app.use("/api/*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    const signatureVerifiedWebhook = c.req.path === "/api/billing/webhook";
    // The token is the capability for RFC 8058 one-click unsubscribe; mail
    // clients POST it without a browser CSRF header or Origin.
    const tokenVerifiedUnsubscribe =
      method === "POST" && /^\/api\/unsubscribe\/[^/]+$/.test(c.req.path);
    if (
      !["GET", "HEAD", "OPTIONS"].includes(method) &&
      !c.req.path.startsWith("/api/auth/") &&
      !signatureVerifiedWebhook &&
      !tokenVerifiedUnsubscribe
    ) {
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
        return jsonError(c, 403, "Request origin is not allowed.", "FORBIDDEN");
      }
      // Cookie-authenticated mutations also need a header a cross-site form
      // cannot set. Bearer API keys are not ambient credentials and are exempt.
      // Stripe signs webhooks, so they authenticate with their signature instead.
      const bearer = c.req.header("authorization")?.trim() ?? "";
      if (!bearer.startsWith("Bearer mk_") && c.req.header("x-moonlight-csrf") !== "1") {
        return jsonError(c, 403, "This request is missing its CSRF protection header.", "CSRF_REQUIRED");
      }
    }
    await next();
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
  // The settings check calls the provider outside the token budget.
  app.use("/api/settings/ai-provider/*", rateLimit("ai-provider-test", 10, 60_000));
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
      const requestId = (c as unknown as { get: (key: string) => unknown }).get("requestId");
      c.header("X-Error-Code", "DB_UNAVAILABLE");
      return c.json(
        {
          ok: false,
          app: "Moonlight CRM",
          db: "down",
          code: "DB_UNAVAILABLE",
          requestId: typeof requestId === "string" ? requestId : null,
        },
        503,
      );
    }
  });

  app.on(["GET", "POST"], "/api/auth/*", (c) => handleAuthRequest(c));

  app.route("/api", api);

  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api/")) return jsonError(c, 404, "Not found");
    let requested = c.req.path === "/" ? "/index.html" : c.req.path;
    try {
      requested = decodeURIComponent(requested);
    } catch {
      return jsonError(c, 404, "Not found");
    }
    if (requested.includes("..") || requested.includes("\\") || requested.includes("\0")) {
      return jsonError(c, 404, "Not found");
    }
    const root = frontendDistRoot();
    const candidate = Bun.file(`${root}${requested}`);
    if (await candidate.exists()) return withPortalPageHeaders(new Response(candidate), c.req.path);
    const index = Bun.file(`${root}/index.html`);
    if (await index.exists()) return withPortalPageHeaders(new Response(index), c.req.path);
    return jsonError(c, 404, "Not found");
  });

  app.notFound((c) => jsonError(c, 404, "Not found"));
  app.onError((error, c) => handleRouteError(c, error));

  const port = Number(process.env.API_PORT ?? 8787);
  const hostname = process.env.API_HOST ?? "0.0.0.0";
  const server = Bun.serve({
    port,
    hostname,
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
  startDesktopBridgeWorker();
  logAiConfig();
  console.log(`[api] Moonlight CRM API listening on http://${hostname}:${server.port}`);
  return server;
}
