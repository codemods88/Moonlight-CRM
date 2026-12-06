import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { handleRouteError, HttpError, jsonError, requireWorkspace, type AppEnv } from "../lib/http";
import { isAdminRole, requirePermission } from "../lib/permissions";
import { prismaUnscoped } from "../lib/prisma";
import {
  listChanges,
  parsePushOperations,
  pushOperations,
  snapshotMetadata,
  snapshotPage,
  syncHead,
  touchSyncClient,
} from "../services/sync";

const sync = new Hono<AppEnv>();

function integerQuery(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new HttpError(400, "The cursor must be a non-negative integer.");
  return Math.trunc(parsed);
}

function limitQuery(value: string | undefined, fallback: number): number {
  const parsed = integerQuery(value, fallback);
  if (parsed < 1) throw new HttpError(400, "The limit must be at least 1.");
  return Math.min(parsed, 1000);
}

/**
 * Sync exposes the whole workspace, so a narrow member scope cannot use it
 * without leaking records. Admins and workspace-scoped members are allowed;
 * team/own scopes must use the normal API. API-key scopes are still checked by
 * requirePermission below.
 */
async function syncSession(c: Parameters<typeof requireWorkspace>[0]) {
  const session = await requireWorkspace(c);
  if (!isAdminRole(session.user.role)) {
    const workspace = await prismaUnscoped.workspace.findUnique({
      where: { id: session.workspaceId },
      select: { teamScoping: true },
    });
    if (session.user.dataScope !== "workspace" || workspace?.teamScoping) {
      throw new HttpError(
        403,
        "Desktop sync requires workspace-wide record access. Ask an administrator for a workspace-scoped API key.",
      );
    }
  }
  return session;
}

sync.get("/sync/status", async (c) => {
  try {
    await requirePermission(c, "records.read");
    const session = await syncSession(c);
    const status = await syncHead(session.workspaceId);
    const clientId = c.req.query("clientId");
    if (clientId) {
      await touchSyncClient(
        session.workspaceId,
        session.user.id,
        clientId,
        status.serverSeq,
        c.req.query("platform"),
      );
    }
    c.header("Cache-Control", "no-store");
    return c.json({ ...status, workspaceId: session.workspaceId, userId: session.user.id });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sync.get("/sync/snapshot", async (c) => {
  try {
    await requirePermission(c, "records.read");
    const session = await syncSession(c);
    const entity = c.req.query("entity");
    if (!entity) {
      c.header("Cache-Control", "no-store");
      return c.json(await snapshotMetadata(session.workspaceId));
    }
    const page = await snapshotPage(
      session.workspaceId,
      entity,
      c.req.query("after") || undefined,
      limitQuery(c.req.query("limit"), 500),
    );
    c.header("Cache-Control", "no-store");
    return c.json(page);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sync.get("/sync/changes", async (c) => {
  try {
    await requirePermission(c, "records.read");
    const session = await syncSession(c);
    const since = integerQuery(c.req.query("since"), 0);
    const limit = limitQuery(c.req.query("limit"), 500);
    const page = await listChanges(session.workspaceId, since, limit);
    const clientId = c.req.query("clientId");
    if (clientId) {
      await touchSyncClient(
        session.workspaceId,
        session.user.id,
        clientId,
        page.nextCursor,
        c.req.query("platform"),
      );
    }
    c.header("Cache-Control", "no-store");
    return c.json(page);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sync.post("/sync/push", async (c) => {
  try {
    await requirePermission(c, "records.write");
    const session = await syncSession(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError(c, 400, "The sync request must be valid JSON.");
    }
    const parsed = parsePushOperations(body);
    if (parsed.operations.some((operation) => operation.operation === "delete")) {
      await requirePermission(c, "records.delete");
    }
    const result = await pushOperations(session.workspaceId, parsed.clientId, parsed.operations);
    await touchSyncClient(
      session.workspaceId,
      session.user.id,
      parsed.clientId,
      result.newCursor,
      typeof body === "object" && body !== null ? String((body as Record<string, unknown>).platform ?? "") : undefined,
    );
    c.header("Cache-Control", "no-store");
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sync.get("/sync/stream", async (c) => {
  try {
    await requirePermission(c, "records.read");
    const session = await syncSession(c);
    const headerCursor = c.req.header("last-event-id");
    let cursor = integerQuery(headerCursor ?? c.req.query("since"), 0);
    const clientId = c.req.query("clientId");
    if (clientId) {
      await touchSyncClient(
        session.workspaceId,
        session.user.id,
        clientId,
        cursor,
        c.req.query("platform"),
      );
    }
    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      let aborted = false;
      let lastPing = Date.now();
      stream.onAbort(() => {
        aborted = true;
      });
      const status = await syncHead(session.workspaceId);
      await stream.writeSSE({ event: "ready", data: JSON.stringify(status) });
      while (!aborted) {
        const page = await listChanges(session.workspaceId, cursor, 200);
        for (const change of page.changes) {
          await stream.writeSSE({
            id: String(change.seq),
            event: "change",
            data: JSON.stringify(change),
          });
        }
        if (page.changes.length) cursor = page.nextCursor;
        if (Date.now() - lastPing >= 15_000) {
          await stream.writeSSE({ event: "ping", data: String(cursor) });
          lastPing = Date.now();
        }
        await stream.sleep(page.changes.length ? 100 : 1_000);
      }
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default sync;
