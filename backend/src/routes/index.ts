import crypto from "node:crypto";
import { Hono } from "hono";
import meta from "./meta";
import views from "./views";
import contacts from "./contacts";
import companies from "./companies";
import deals from "./deals";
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
import { getSessionUser, toSafeUser, type AppEnv } from "../lib/http";
import { collectMetrics } from "../services/observability";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { WORKSPACE_SETTINGS_SELECT } from "../lib/workspaceSettings";

const api = new Hono<AppEnv>();

api.use("*", async (c, next) => {
  const session = await getSessionUser(c);
  c.set("sessionUser", session);
  const path = c.req.path.replace(/^\/api/, "") || "/";
  const allowedWithoutWorkspace =
    path === "/health" ||
    path === "/me" ||
    path === "/metrics" ||
    path.startsWith("/account") ||
    path.startsWith("/workspaces");
  if (session && !session.user.workspaceId && !allowedWithoutWorkspace) {
    return c.json({ error: "Create or join a workspace before using the CRM." }, 403);
  }
  if (session?.user.workspaceId) {
    const workspace = await prismaUnscoped.workspace.findUnique({
      where: { id: session.user.workspaceId },
      select: { teamScoping: true },
    });
    let visibleOwnerIds: string[] | undefined;
    let accessibleMailboxIds: string[] | undefined;
    if (workspace?.teamScoping && !["super_admin", "admin"].includes(session.user.role)) {
      const members = await prismaUnscoped.user.findMany({
        where: { workspaceId: session.user.workspaceId, teamId: session.user.teamId ?? session.user.id },
        select: { id: true },
      });
      visibleOwnerIds = members.map((member) => member.id);
      if (!visibleOwnerIds.length) visibleOwnerIds = [session.user.id];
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
      const mailboxIds = [
        ...new Set([...grants, ...teamGrants].map((grant) => grant.mailboxId)),
      ];
      if (mailboxIds.length) accessibleMailboxIds = mailboxIds;
    }
    return runWithWorkspace(session.user.workspaceId, next, { visibleOwnerIds, accessibleMailboxIds });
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
  const workspace = session.user.workspaceId
    ? await prismaUnscoped.workspace.findUnique({
        where: { id: session.user.workspaceId },
        select: WORKSPACE_SETTINGS_SELECT,
      })
    : null;
  const team = session.user.teamId
    ? await prisma.team.findUnique({ where: { id: session.user.teamId }, select: { id: true, name: true } })
    : null;
  return c.json({
    user: {
      ...toSafeUser(session.user),
      team,
      workspace,
    },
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
api.route("/", events);
api.route("/", views);
api.route("/", contacts);
api.route("/", companies);
api.route("/", deals);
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
api.route("/", imports);
api.route("/", account);

export default api;
