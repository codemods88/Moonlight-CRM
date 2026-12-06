import { Hono } from "hono";
import { handleRouteError, HttpError, requireAdmin, type AppEnv } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import { optionalString, requiredString } from "../lib/validate";
import { requireEntitlement } from "../services/entitlements";
import { DOMAIN_EVENT_TYPES } from "../services/domainEvents";
import { listDeadFanoutJobs, retryJob } from "../services/jobs";
import { getUsageSummary } from "../services/usage";
import { audit } from "../services/recordWrite";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  isWebhookKind,
  listWebhookDeliveries,
  listWebhookEndpoints,
  retryWebhookDelivery,
  rotateWebhookSecret,
  sendTestWebhook,
  updateWebhookEndpoint,
} from "../services/webhooks";
import {
  getCalendarFeed,
  issueCalendarFeed,
  renderCalendarFeed,
  resolveCalendarFeed,
  revokeCalendarFeeds,
} from "../services/calendarFeed";

const automation = new Hono<AppEnv>();

/**
 * Calendar clients cannot send a session cookie, so the feed is authorised by
 * its unguessable token. Only the hash of that token is stored.
 */
automation.get("/calendar/feed/:token", async (c) => {
  try {
    const raw = c.req.param("token");
    const token = raw.endsWith(".ics") ? raw.slice(0, -4) : raw;
    const feed = await resolveCalendarFeed(token);
    if (!feed) return c.json({ error: "That calendar feed is not available." }, 404);
    const body = await renderCalendarFeed({ workspaceId: feed.workspaceId, name: feed.name });
    c.header("Content-Type", "text/calendar; charset=utf-8");
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Disposition", `inline; filename="moonlight-${feed.tokenPrefix}.ics"`);
    return c.body(body);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/**
 * Automation is an admin surface and requires the automation.workflows module.
 * Keeping the entitlement check in each route avoids gating the public feed.
 */
async function requireAutomationAdmin(c: Parameters<typeof requireAdmin>[0]) {
  const session = await requireAdmin(c);
  await requireEntitlement(c, "automation.workflows");
  return session;
}

automation.get("/automation", async (c) => {
  try {
    const { workspaceId } = await requireAutomationAdmin(c);
    const [endpoints, deliveries, jobs, stuckDispatches, calendarFeed, usage, recentEvents] = await Promise.all([
      listWebhookEndpoints(workspaceId),
      listWebhookDeliveries(workspaceId, { take: 25 }),
      prismaUnscoped.job.groupBy({
        by: ["status"],
        where: { workspaceId },
        _count: { _all: true },
      }),
      listDeadFanoutJobs(workspaceId),
      getCalendarFeed(workspaceId),
      getUsageSummary(workspaceId),
      prismaUnscoped.domainEvent.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          type: true,
          aggregateType: true,
          aggregateId: true,
          publishedAt: true,
          createdAt: true,
        },
      }),
    ]);
    c.header("Cache-Control", "private, no-store");
    return c.json({
      endpoints,
      deliveries,
      jobs: jobs.map((row) => ({ status: row.status, count: row._count._all })),
      stuckDispatches,
      calendarFeed,
      usage: usage.find((row) => row.metric === "automation.runs") ?? null,
      eventTypes: DOMAIN_EVENT_TYPES,
      recentEvents,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/endpoints", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Name", 80);
    const kind = body.kind === undefined ? "webhook" : body.kind;
    if (!isWebhookKind(kind)) throw new HttpError(400, "Choose webhook, Slack or Teams.");
    const url = requiredString(body.url, "Webhook URL", 1_000);
    const result = await createWebhookEndpoint({
      workspaceId,
      actorId: user.id,
      name,
      kind,
      url,
      eventTypes: body.eventTypes,
    });
    await audit(
      user.id,
      "automation.endpoint_created",
      "webhook_endpoint",
      result.endpoint.id,
      `Added ${kind} destination ${name}`,
      { kind, host: result.endpoint.host, eventTypes: result.endpoint.eventTypes },
    );
    return c.json(result, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.patch("/automation/endpoints/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const patch: { name?: string; url?: string; eventTypes?: unknown; enabled?: boolean } = {};
    if (body.name !== undefined) patch.name = requiredString(body.name, "Name", 80);
    if (body.url !== undefined) patch.url = requiredString(body.url, "Webhook URL", 1_000);
    if (body.eventTypes !== undefined) patch.eventTypes = body.eventTypes;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    const endpoint = await updateWebhookEndpoint(workspaceId, c.req.param("id"), patch);
    if (!endpoint) return c.json({ error: "That destination could not be found." }, 404);
    await audit(
      user.id,
      "automation.endpoint_updated",
      "webhook_endpoint",
      endpoint.id,
      `Updated destination ${endpoint.name}`,
      { enabled: endpoint.enabled, eventTypes: endpoint.eventTypes },
    );
    return c.json({ endpoint });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.delete("/automation/endpoints/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const removed = await deleteWebhookEndpoint(workspaceId, c.req.param("id"));
    if (!removed) return c.json({ error: "That destination could not be found." }, 404);
    await audit(
      user.id,
      "automation.endpoint_deleted",
      "webhook_endpoint",
      c.req.param("id"),
      "Deleted a webhook destination",
    );
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/endpoints/:id/rotate-secret", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const rotated = await rotateWebhookSecret(workspaceId, c.req.param("id"));
    if (!rotated) return c.json({ error: "That destination could not be found." }, 404);
    await audit(
      user.id,
      "automation.endpoint_secret_rotated",
      "webhook_endpoint",
      c.req.param("id"),
      "Rotated a webhook signing secret",
    );
    return c.json(rotated);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/endpoints/:id/test", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const result = await sendTestWebhook(workspaceId, c.req.param("id"));
    await audit(
      user.id,
      "automation.endpoint_tested",
      "webhook_endpoint",
      c.req.param("id"),
      result.delivered ? "Sent a test delivery" : "A test delivery failed",
      { status: result.status, responseStatus: result.responseStatus },
    );
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.get("/automation/deliveries", async (c) => {
  try {
    const { workspaceId } = await requireAutomationAdmin(c);
    const endpointId = optionalString(c.req.query("endpointId"), "Destination", 80) ?? undefined;
    const status = optionalString(c.req.query("status"), "Status", 20) ?? undefined;
    const deliveries = await listWebhookDeliveries(workspaceId, { endpointId, status, take: 50 });
    c.header("Cache-Control", "private, no-store");
    return c.json({ deliveries });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/deliveries/:id/retry", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const delivery = await retryWebhookDelivery(workspaceId, c.req.param("id"));
    if (!delivery) return c.json({ error: "That delivery could not be found." }, 404);
    await audit(
      user.id,
      "automation.delivery_retried",
      "webhook_delivery",
      delivery.id,
      `Re-queued a ${delivery.eventType} delivery`,
    );
    return c.json({ delivery });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.get("/automation/jobs", async (c) => {
  try {
    const { workspaceId } = await requireAutomationAdmin(c);
    const jobs = await prismaUnscoped.job.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        type: true,
        status: true,
        attempts: true,
        maxAttempts: true,
        lastError: true,
        runAt: true,
        finishedAt: true,
        createdAt: true,
      },
    });
    c.header("Cache-Control", "private, no-store");
    return c.json({ jobs });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/jobs/:id/retry", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const job = await retryJob(workspaceId, c.req.param("id"));
    if (!job) return c.json({ error: "That job could not be found." }, 404);
    await audit(user.id, "automation.job_retried", "job", job.id, `Re-queued a ${job.type} job`);
    return c.json({ job: { id: job.id, type: job.type, status: job.status } });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.post("/automation/calendar", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const name = optionalString(body.name, "Feed name", 80) ?? undefined;
    const result = await issueCalendarFeed({ workspaceId, actorId: user.id, name });
    await audit(
      user.id,
      "automation.calendar_issued",
      "calendar_feed",
      result.feed.id,
      "Issued a calendar subscription",
    );
    return c.json({
      feed: result.feed,
      url: `/api/calendar/feed/${result.token}.ics`,
      token: result.token,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

automation.delete("/automation/calendar", async (c) => {
  try {
    const { user, workspaceId } = await requireAutomationAdmin(c);
    const revoked = await revokeCalendarFeeds(workspaceId);
    await audit(
      user.id,
      "automation.calendar_revoked",
      "calendar_feed",
      null,
      "Revoked calendar subscriptions",
      { revoked },
    );
    return c.json({ ok: true, revoked });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default automation;
