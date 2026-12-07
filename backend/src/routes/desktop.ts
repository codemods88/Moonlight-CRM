import { Hono } from "hono";
import { handleRouteError, jsonError, requireAdmin, type AppEnv } from "../lib/http";
import {
  clearDesktopLink,
  desktopMode,
  desktopStatus,
  linkDesktop,
  listDesktopConflicts,
  resolveDesktopConflict,
  syncDesktopNow,
} from "../services/desktopBridge";

const desktop = new Hono<AppEnv>();

desktop.use("/desktop/*", async (c, next) => {
  if (!desktopMode()) return jsonError(c, 404, "Not found");
  await next();
});

desktop.get("/desktop/sync/status", async (c) => {
  try {
    const session = await requireAdmin(c);
    c.header("Cache-Control", "no-store");
    return c.json(await desktopStatus(session.workspaceId));
  } catch (error) {
    return handleRouteError(c, error);
  }
});

desktop.post("/desktop/sync/link", async (c) => {
  try {
    const session = await requireAdmin(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError(c, 400, "The link request must be valid JSON.");
    }
    if (!body || typeof body !== "object") return jsonError(c, 400, "The link request is invalid.");
    const input = body as Record<string, unknown>;
    c.header("Cache-Control", "no-store");
    return c.json(
      await linkDesktop({
        workspaceId: session.workspaceId,
        userId: session.user.id,
        cloudUrl: input.cloudUrl,
        token: input.token,
        adoptLocal: input.adoptLocal === true,
      }),
    );
  } catch (error) {
    return handleRouteError(c, error);
  }
});

desktop.post("/desktop/sync/now", async (c) => {
  try {
    const session = await requireAdmin(c);
    // An explicit Sync now is the user asking for every pending retry, including
    // one still inside its dependency retry delay.
    await syncDesktopNow(session.workspaceId, { forceRetry: true });
    c.header("Cache-Control", "no-store");
    return c.json(await desktopStatus(session.workspaceId));
  } catch (error) {
    return handleRouteError(c, error);
  }
});

desktop.get("/desktop/sync/conflicts", async (c) => {
  try {
    const session = await requireAdmin(c);
    c.header("Cache-Control", "no-store");
    return c.json({ conflicts: await listDesktopConflicts(session.workspaceId) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

desktop.post("/desktop/sync/conflicts/resolve", async (c) => {
  try {
    const session = await requireAdmin(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError(c, 400, "The resolve request must be valid JSON.");
    }
    if (!body || typeof body !== "object") return jsonError(c, 400, "The resolve request is invalid.");
    const input = body as Record<string, unknown>;
    if (typeof input.entityType !== "string" || typeof input.entityId !== "string") {
      return jsonError(c, 400, "Choose the conflicting record to resolve.");
    }
    if (
      input.resolution !== "keep-local" &&
      input.resolution !== "use-cloud" &&
      input.resolution !== "discard-local"
    ) {
      return jsonError(c, 400, "Choose whether to keep the local change, use the cloud version, or discard it.");
    }
    c.header("Cache-Control", "no-store");
    return c.json(
      await resolveDesktopConflict({
        workspaceId: session.workspaceId,
        entityType: input.entityType,
        entityId: input.entityId,
        resolution: input.resolution,
      }),
    );
  } catch (error) {
    return handleRouteError(c, error);
  }
});

desktop.delete("/desktop/sync/link", async (c) => {
  try {
    const session = await requireAdmin(c);
    await clearDesktopLink(session.workspaceId);
    c.header("Cache-Control", "no-store");
    return c.json(await desktopStatus(session.workspaceId));
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default desktop;
