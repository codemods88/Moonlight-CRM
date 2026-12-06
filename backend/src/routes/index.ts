import crypto from "node:crypto";
import { Hono } from "hono";
import meta from "./meta";
import views from "./views";
import contacts from "./contacts";
import companies from "./companies";
import deals from "./deals";
import commercial from "./commercial";
import tickets from "./tickets";
import tasks from "./tasks";
import activities from "./activities";
import search from "./search";
import notifications from "./notifications";
import conversations from "./conversations";
import sequences from "./sequences";
import templates from "./templates";
import reports from "./reports";
import settings from "./settings";
import commercialSpine from "./commercialSpine";
import aiCopilot from "./aiCopilot";
import automation from "./automation";
import backups from "./backups";
import apiKeys from "./apiKeys";
import recordShares from "./recordShares";
import openapi from "./openapi";
import imports from "./imports";
import account from "./account";
import workspaces from "./workspaces";
import customFields from "./customFields";
import trash from "./trash";
import outbox from "./outbox";
import mailboxes from "./mailboxes";
import attachments from "./attachments";
import quarantine from "./quarantine";
import mailboxExport from "./mailboxExport";
import events from "./events";
import unsubscribe from "./unsubscribe";
import portal from "./portal";
import billing from "./billing";
import sync from "./sync";
import desktop from "./desktop";
import { getSessionUser, HttpError, toSafeUser, type AppEnv } from "../lib/http";
import { authenticateApiKey } from "../lib/apiKeys";
import {
  effectivePermissions,
  isAdminRole,
  requiredPermission,
  requirePermission,
  visibleOwnerIdsFor,
} from "../lib/permissions";
import { audit } from "../services/recordWrite";
import { collectMetrics } from "../services/observability";
import { logger } from "../lib/logger";
import { consumeRateLimit } from "../lib/rateLimit";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { WORKSPACE_SETTINGS_SELECT } from "../lib/workspaceSettings";
import { sessionIdlePolicy } from "../lib/sessionPolicy";
import { completeBootstrapSetupIfMfaEnabled, workspaceCreationAccess } from "../lib/workspaceBootstrap";
import { getWorkspaceEntitlements } from "../services/entitlements";

const api = new Hono<AppEnv>();

api.use("*", async (c, next) => {
  const path = c.req.path.replace(/^\/api/, "") || "/";
  const authorization = c.req.header("authorization");
  const apiKey = path.startsWith("/auth") || path === "/health" || path === "/metrics"
    ? null
    : await authenticateApiKey(authorization);
  if (!apiKey && authorization?.startsWith("Bearer mk_")) {
    // The token itself is never logged; only that a key was presented and rejected.
    logger.warn("auth.api_key_rejected", { route: path, method: c.req.method });
  }
  if (apiKey) {
    const keyLimit = await consumeRateLimit(`api-key:${apiKey.keyId}`, 600, 60_000);
    if (!keyLimit.ok) {
      c.header("Retry-After", String(keyLimit.retryAfter));
      return c.json({ error: "This API key is sending requests too quickly." }, 429);
    }
  }
  const session = apiKey
    ? { user: apiKey.user, sessionId: "api-key" }
    : await getSessionUser(c);
  c.set("sessionUser", session);
  c.set(
    "apiKey",
    apiKey ? { id: apiKey.keyId, scopes: apiKey.scopes, serviceAccountId: apiKey.serviceAccountId } : null,
  );

  const allowedWithoutWorkspace =
    path === "/health" ||
    path === "/me" ||
    path === "/metrics" ||
    path.startsWith("/account") ||
    path.startsWith("/workspaces");
  if (session && !session.user.workspaceId && !allowedWithoutWorkspace) {
    return c.json({ error: "Create or join a workspace before using the CRM." }, 403);
  }

  const apiKeyCanReadAudit = path === "/settings/audit" || path.startsWith("/settings/audit/");
  const apiKeyCanInvite = path === "/workspaces/invites" || path.startsWith("/workspaces/invites/");
  if (
    apiKey &&
    (path === "/settings" ||
      (path.startsWith("/settings/") && !apiKeyCanReadAudit) ||
      path.startsWith("/account") ||
      (path.startsWith("/billing") && path !== "/billing/catalog") ||
      (path.startsWith("/workspaces") && !apiKeyCanInvite))
  ) {
    return c.json({ error: "API keys cannot access account or workspace administration routes." }, 403);
  }

  if (session?.user.workspaceId) {
    if (session.user.bootstrapSetupRequired) {
      const completed = await completeBootstrapSetupIfMfaEnabled(session.user, session.user.workspaceId);
      if (completed) {
        session.user.bootstrapSetupRequired = false;
        session.user.bootstrapSetupCompletedAt = new Date();
        await audit(
          session.user.id,
          "bootstrap.setup_completed",
          "user",
          session.user.id,
          "First Super Admin completed mandatory MFA setup",
        ).catch(() => undefined);
        logger.info("bootstrap.setup_completed", {
          userId: session.user.id,
          workspaceId: session.user.workspaceId,
        });
      }
      // The first Super Admin can reach only the account shell until MFA is
      // active. This is enforced server-side so direct API calls cannot bypass
      // the setup screen.
      const bootstrapSetupExempt = path === "/me" || path === "/health";
      if (session.user.bootstrapSetupRequired && !bootstrapSetupExempt) {
        return c.json(
          {
            error: "Complete mandatory MFA setup for the first Super Admin before using the CRM.",
            code: "BOOTSTRAP_SETUP_REQUIRED",
          },
          403,
        );
      }
    }

    const workspace = await prismaUnscoped.workspace.findUnique({
      where: { id: session.user.workspaceId },
      select: { teamScoping: true, requireMfaForAdmins: true },
    });

    const mfaExempt =
      (path === "/settings" && c.req.method === "GET") ||
      path === "/me" ||
      path === "/health" ||
      path === "/account/profile" ||
      path === "/account/reset-password" ||
      path === "/workspaces/current" ||
      path === "/workspaces/accept" ||
      path.startsWith("/workspaces/invite/");
    if (
      workspace?.requireMfaForAdmins &&
      isAdminRole(session.user.role) &&
      !session.user.twoFactorEnabled &&
      !mfaExempt
    ) {
      return c.json(
        { error: "Multi-factor authentication is required for administrators.", code: "MFA_REQUIRED" },
        403,
      );
    }

    const teamScoping = Boolean(workspace?.teamScoping);
    const members = !isAdminRole(session.user.role)
      ? await prismaUnscoped.user.findMany({
          where: {
            workspaceId: session.user.workspaceId,
            teamId: session.user.teamId ?? session.user.id,
          },
          select: { id: true },
        })
      : [];
    const visibleOwnerIds = visibleOwnerIdsFor(
      session.user,
      teamScoping,
      members.map((member) => member.id),
    );

    let accessibleMailboxIds: string[] | undefined;
    if (!isAdminRole(session.user.role)) {
      const now = new Date();
      const [grants, teamGrants] = await Promise.all([
        prismaUnscoped.mailboxAccess.findMany({
          where: {
            workspaceId: session.user.workspaceId,
            userId: session.user.id,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { mailboxId: true },
        }),
        session.user.teamId
          ? prismaUnscoped.mailboxTeamAccess.findMany({
              where: {
                workspaceId: session.user.workspaceId,
                teamId: session.user.teamId,
                OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
              },
              select: { mailboxId: true },
            })
          : Promise.resolve([]),
      ]);
      accessibleMailboxIds = [...new Set([...grants, ...teamGrants].map((grant) => grant.mailboxId))];
    }

    const sharedReadIds: Record<string, string[]> = {};
    const sharedWriteIds: Record<string, string[]> = {};
    if (!isAdminRole(session.user.role) && visibleOwnerIds) {
      const shares = await prismaUnscoped.recordShare.findMany({
        where: {
          workspaceId: session.user.workspaceId,
          OR: [{ userId: session.user.id }, ...(session.user.teamId ? [{ teamId: session.user.teamId }] : [])],
        },
        select: { resourceType: true, resourceId: true, level: true },
      });
      for (const share of shares) {
        (sharedReadIds[share.resourceType] ??= []).push(share.resourceId);
        if (share.level === "write") (sharedWriteIds[share.resourceType] ??= []).push(share.resourceId);
      }
    }

    return runWithWorkspace(
      session.user.workspaceId,
      async () => {
        const permission = requiredPermission(c.req.method, path);
        try {
          if (permission) await requirePermission(c, permission);
        } catch (error) {
          if (error instanceof HttpError && error.status === 403) {
            await audit(
              session.user.id,
              "access.denied",
              "permission",
              null,
              `Denied ${c.req.method} ${path}`,
              { permission: permission ?? null, apiKey: apiKey?.keyId ?? null },
            ).catch(() => undefined);
          }
          throw error;
        }
        await next();
      },
      {
        visibleOwnerIds,
        accessibleMailboxIds,
        sharedReadIds,
        sharedWriteIds,
        apiKeyId: apiKey?.keyId,
        actorType: apiKey ? (apiKey.serviceAccountId ? "service_account" : "api_key") : "user",
      },
    );
  }
  return next();
});

api.get("/health", async (c) => {
  try {
    await prismaUnscoped.$queryRawUnsafe("SELECT 1");
    return c.json({ ok: true, app: "Moonlight CRM", db: "ok" });
  } catch {
    return c.json({ ok: false, app: "Moonlight CRM", db: "unavailable" }, 503);
  }
});

/** Constant-time bearer comparison so the metrics token is not timing-probed. */
function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const supplied = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${token}`);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

api.get("/metrics", async (c) => {
  const token = process.env.METRICS_TOKEN?.trim();
  if (token) {
    if (!bearerMatches(c.req.header("authorization"), token)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
  } else {
    const session = c.get("sessionUser");
    if (!session) return c.json({ error: "Unauthorized" }, 401);
    if (session.user.role !== "super_admin") {
      return c.json({ error: "Only a Super Admin can read metrics." }, 403);
    }
  }
  try {
    const metrics = await collectMetrics(
      new Date(),
      token ? undefined : (c.get("sessionUser")?.user.workspaceId as string | undefined),
    );
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    return c.body(metrics);
  } catch (error) {
    console.error("[metrics] collection failed", error instanceof Error ? error.name : "unknown");
    return c.json({ error: "Metrics are temporarily unavailable." }, 503);
  }
});

api.get("/me", async (c) => {
  const session = await getSessionUser(c);
  if (!session) return c.json({ user: null }, 401);
  const [workspace, entitlements] = await Promise.all([
    session.user.workspaceId
      ? prismaUnscoped.workspace.findUnique({
          where: { id: session.user.workspaceId },
          select: WORKSPACE_SETTINGS_SELECT,
        })
      : Promise.resolve(null),
    session.user.workspaceId
      ? getWorkspaceEntitlements(session.user.workspaceId)
      : Promise.resolve(null),
  ]);
  const team = session.user.teamId
    ? await prisma.team.findUnique({ where: { id: session.user.teamId }, select: { id: true, name: true } })
    : null;
  const workspaceAccess = await workspaceCreationAccess(session.user);
  return c.json({
    user: {
      ...toSafeUser(session.user),
      team,
      workspace,
      permissions: [...effectivePermissions(session.user)],
      mfaRequired: Boolean(
        workspace?.requireMfaForAdmins &&
          isAdminRole(session.user.role) &&
          !session.user.twoFactorEnabled,
      ),
    },
    sessionPolicy: sessionIdlePolicy(),
    emailVerificationRequired: workspaceAccess.verificationRequired,
    emailVerificationPolicy: workspaceAccess.policy,
    setupTokenRequired: workspaceAccess.setupTokenRequired,
    emailDeliveryConfigured: workspaceAccess.deliveryConfigured,
    emailDeliveryMode: workspaceAccess.deliveryMode,
    entitlements: entitlements?.entitlements ?? [],
    firstWorkspace: workspaceAccess.firstWorkspace,
    bootstrapInProgress: workspaceAccess.bootstrapInProgress,
    bootstrapOwnerRequired: workspaceAccess.bootstrapOwnerConfigured,
  });
});

api.route("/", meta);
api.route("/", workspaces);
api.route("/", customFields);
api.route("/", trash);
api.route("/", outbox);
api.route("/", mailboxes);
api.route("/", mailboxExport);
api.route("/", quarantine);
api.route("/", attachments);
api.route("/", unsubscribe);
api.route("/", portal);
api.route("/", billing);
api.route("/", sync);
api.route("/", desktop);
api.route("/", events);
api.route("/", views);
api.route("/", contacts);
api.route("/", companies);
api.route("/", deals);
api.route("/", commercial);
api.route("/", tickets);
api.route("/", tasks);
api.route("/", activities);
api.route("/", search);
api.route("/", notifications);
api.route("/", conversations);
api.route("/", sequences);
api.route("/", templates);
api.route("/", reports);
api.route("/", settings);
api.route("/", commercialSpine);
api.route("/", aiCopilot);
api.route("/", automation);
api.route("/", backups);
api.route("/", apiKeys);
api.route("/", recordShares);
api.route("/", openapi);
api.route("/", imports);
api.route("/", account);

export default api;
