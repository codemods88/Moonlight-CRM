import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { enqueueJob, recoverStaleJobs, runJobQueue } from "../src/services/jobs";
import { installAutomationHandlers } from "../src/services/automationRuntime";
import { dispatchDomainEvent } from "../src/services/webhooks";
import { isBlockedOutboundAddress } from "../src/lib/outboundUrl";

const ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
const startedAt = new Date();

let admin: Session;
let workspaceId: string;
let receiver: ReturnType<typeof Bun.serve>;
const received: { path: string; headers: Headers; body: string }[] = [];
const flaky = { attempts: 0 };
const endpointIds: string[] = [];

type CreatedEndpoint = { endpoint: { id: string; hasSecret: boolean; eventTypes: string[] }; secret: string | null };
type DeliveryRow = { id: string; endpointId: string; status: string; attempts: number; lastError: string | null };

async function createEndpoint(name: string, path: string, eventTypes: string[]): Promise<CreatedEndpoint> {
  const result = await apiJson<CreatedEndpoint>(admin, "/api/automation/endpoints", {
    method: "POST",
    json: {
      name: `${name} ${run}`,
      kind: "webhook",
      url: `http://127.0.0.1:${receiver.port}${path}`,
      eventTypes,
    },
  });
  endpointIds.push(result.endpoint.id);
  return result;
}

function contactJson() {
  const local = `automation-${run}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    firstName: "Automation",
    lastName: "Probe",
    email: `${local}@brightwavesolar.example`,
  };
}

/** One pass fans an event out; the next pass delivers the created job. */
async function drainQueue() {
  await runJobQueue(new Date(), { workspaceId });
  await runJobQueue(new Date(), { workspaceId });
}

function requestsFor(path: string) {
  return received.filter((entry) => entry.path === path);
}

beforeAll(async () => {
  await getTestServer();
  installAutomationHandlers();
  admin = await login(ADMIN);
  const me = await apiJson<{ user: { workspaceId: string } }>(admin, "/api/me");
  workspaceId = me.user.workspaceId;
  await apiJson(admin, "/api/settings/plan", { method: "PUT", json: { planId: "growth" } });

  receiver = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = await req.text();
      received.push({ path, headers: req.headers, body });
      if (path === "/redirect-private") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://10.20.30.40/internal" },
        });
      }
      if (path === "/flaky") {
        flaky.attempts += 1;
        if (flaky.attempts === 1) return new Response("try again", { status: 500 });
      }
      if (path === "/never") return new Response("nope", { status: 503 });
      return new Response("ok");
    },
  });
});

afterAll(async () => {
  receiver?.stop(true);
  if (!admin) return;
  await prismaUnscoped.webhookEndpoint.deleteMany({
    where: { id: { in: endpointIds } },
  });
  await prismaUnscoped.domainEvent.deleteMany({
    where: { workspaceId, createdAt: { gte: startedAt } },
  });
  await prismaUnscoped.job.deleteMany({ where: { workspaceId, createdAt: { gte: startedAt } } });
  await prismaUnscoped.calendarFeed.deleteMany({ where: { workspaceId } });
  await request(admin, "/api/settings/plan", { method: "PUT", json: { planId: "growth" } }).catch(
    () => undefined,
  );
});

describe("automation entitlement", () => {
  it("requires the automation module on the workspace plan", async () => {
    await apiJson(admin, "/api/settings/plan", { method: "PUT", json: { planId: "core" } });
    try {
      const denied = await request(admin, "/api/automation");
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain("Automation");
    } finally {
      await apiJson(admin, "/api/settings/plan", { method: "PUT", json: { planId: "growth" } });
    }
  });
});

describe("durable jobs", () => {
  it("returns the existing job for a duplicate idempotency key", async () => {
    const key = `idem-${run}-${crypto.randomUUID()}`;
    const first = await enqueueJob({
      workspaceId,
      type: "test.noop",
      payload: { step: 1 },
      idempotencyKey: key,
    });
    try {
      const second = await enqueueJob({
        workspaceId,
        type: "test.noop",
        payload: { step: 2 },
        idempotencyKey: key,
      });
      expect(second.id).toBe(first.id);
      expect(second.payload).toBe(first.payload);
    } finally {
      await prismaUnscoped.job.delete({ where: { id: first.id } });
    }
  });

  it("reclaims a job whose worker died without resetting its attempts", async () => {
    const stale = await prismaUnscoped.job.create({
      data: {
        workspaceId,
        type: "test.stale",
        status: "running",
        attempts: 2,
        lockedAt: new Date(Date.now() - 10 * 60_000),
        lockedBy: "dead-worker",
      },
    });
    try {
      const recovered = await recoverStaleJobs(new Date(), workspaceId);
      expect(recovered).toBeGreaterThanOrEqual(1);
      const row = await prismaUnscoped.job.findUniqueOrThrow({ where: { id: stale.id } });
      expect(row.status).toBe("pending");
      expect(row.attempts).toBe(2);
    } finally {
      await prismaUnscoped.job.delete({ where: { id: stale.id } });
    }
  });

  it("re-queues a dead job with a fresh attempt budget", async () => {
    const job = await prismaUnscoped.job.create({
      data: {
        workspaceId,
        type: "test.noop",
        status: "dead",
        attempts: 5,
        maxAttempts: 5,
        lastError: "boom",
        finishedAt: new Date(),
      },
    });
    try {
      const result = await apiJson<{ job: { status: string } }>(
        admin,
        `/api/automation/jobs/${job.id}/retry`,
        { method: "POST" },
      );
      expect(result.job.status).toBe("pending");
      const row = await prismaUnscoped.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(row.attempts).toBe(0);
      expect(row.lastError).toBeNull();
    } finally {
      await prismaUnscoped.job.delete({ where: { id: job.id } });
    }
  });
});

describe("customer webhooks", () => {
  it("creates a signed destination and returns the secret only once", async () => {
    const created = await createEndpoint("Signed", "/unused", ["contact.created"]);
    expect(created.secret?.startsWith("whsec_")).toBe(true);
    expect(created.endpoint.hasSecret).toBe(true);
    expect(created.endpoint.eventTypes).toEqual(["contact.created"]);

    const overview = await request(admin, "/api/automation");
    const text = await overview.text();
    expect(text).not.toContain(created.secret ?? "no-secret");
  });

  it("delivers a signed event with a verifiable HMAC over the raw body", async () => {
    const created = await createEndpoint("Signed", "/signed", ["contact.created"]);
    const contact = contactJson();
    await apiJson(admin, "/api/contacts", { method: "POST", json: contact });
    await drainQueue();

    const requests = requestsFor("/signed");
    expect(requests.length).toBe(1);
    const entry = requests[0];
    expect(entry.headers.get("x-moonlight-event")).toBe("contact.created");
    expect(entry.headers.get("x-moonlight-delivery")).toBeTruthy();
    const timestamp = entry.headers.get("x-moonlight-timestamp");
    expect(timestamp).toBeTruthy();
    const signature = entry.headers.get("x-moonlight-signature");
    const expected = `sha256=${crypto
      .createHmac("sha256", created.secret!)
      .update(`${timestamp}.${entry.body}`)
      .digest("hex")}`;
    expect(signature).toBe(expected);

    const envelope = JSON.parse(entry.body) as {
      id: string;
      type: string;
      aggregateId: string;
      data: { contact: { email: string } };
    };
    expect(envelope.type).toBe("contact.created");
    expect(envelope.id).toBeTruthy();
    expect(envelope.data.contact.email).toBe(contact.email);

    const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { endpointId: created.endpoint.id, eventId: envelope.id },
    });
    expect(delivery.status).toBe("succeeded");
    expect(delivery.attempts).toBe(1);
    expect(delivery.responseStatus).toBe(200);
  });

  it("pauses queued automation jobs when the plan loses the module", async () => {
    const created = await createEndpoint("Gated", "/gated", ["contact.created"]);
    await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });

    await apiJson(admin, "/api/settings/plan", { method: "PUT", json: { planId: "core" } });
    try {
      await drainQueue();
      expect(requestsFor("/gated").length).toBe(0);
      const pending = await prismaUnscoped.job.count({
        where: { workspaceId, status: "pending" },
      });
      expect(pending).toBeGreaterThan(0);
      expect(
        await prismaUnscoped.job.count({ where: { workspaceId, status: "dead" } }),
      ).toBe(0);
    } finally {
      await apiJson(admin, "/api/settings/plan", { method: "PUT", json: { planId: "growth" } });
    }

    await drainQueue();
    expect(requestsFor("/gated").length).toBe(1);
    const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { endpointId: created.endpoint.id },
    });
    expect(delivery.status).toBe("succeeded");
  });

  it("does not duplicate a delivery when the same event is fanned out twice", async () => {
    const created = await createEndpoint("Idempotent", "/idempotent", ["contact.created"]);
    await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
    await drainQueue();

    const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { endpointId: created.endpoint.id },
    });
    await dispatchDomainEvent(delivery.eventId!);
    await dispatchDomainEvent(delivery.eventId!);
    await drainQueue();

    expect(requestsFor("/idempotent").length).toBe(1);
    expect(
      await prismaUnscoped.webhookDelivery.count({ where: { endpointId: created.endpoint.id } }),
    ).toBe(1);
  });

  it("does not deliver events a destination did not subscribe to", async () => {
    const created = await createEndpoint("Deals only", "/filtered", ["deal.created"]);
    await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
    await drainQueue();

    expect(requestsFor("/filtered").length).toBe(0);
    const deliveries = await prismaUnscoped.webhookDelivery.count({
      where: { endpointId: created.endpoint.id },
    });
    expect(deliveries).toBe(0);
  });

  it("retries a failed delivery with the same delivery id and payload", async () => {
    const created = await createEndpoint("Flaky", "/flaky", ["contact.created"]);
    flaky.attempts = 0;
    await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
    await drainQueue();

    let delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { endpointId: created.endpoint.id },
    });
    expect(delivery.status).toBe("failed");
    expect(delivery.attempts).toBe(1);
    expect(requestsFor("/flaky").length).toBe(1);

    // The job backs off; make the retry due now instead of waiting.
    await prismaUnscoped.job.updateMany({
      where: { workspaceId, type: "webhook.deliver", status: "pending" },
      data: { runAt: new Date(0) },
    });
    await runJobQueue(new Date(), { workspaceId });

    delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { id: delivery.id },
    });
    expect(delivery.status).toBe("succeeded");
    expect(delivery.attempts).toBe(2);

    const attempts = requestsFor("/flaky");
    expect(attempts.length).toBe(2);
    expect(attempts[0].headers.get("x-moonlight-delivery")).toBe(
      attempts[1].headers.get("x-moonlight-delivery"),
    );
    expect(attempts[0].body).toBe(attempts[1].body);
  });

  it("parks a delivery as dead after the final attempt", async () => {
    const created = await createEndpoint("Never", "/never", ["contact.created"]);
    await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
    await runJobQueue(new Date(), { workspaceId });

    await prismaUnscoped.job.updateMany({
      where: { workspaceId, type: "webhook.deliver", status: "pending" },
      data: { maxAttempts: 1 },
    });
    await runJobQueue(new Date(), { workspaceId });

    const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
      where: { endpointId: created.endpoint.id },
    });
    expect(delivery.status).toBe("dead");
    expect(delivery.lastError).toContain("503");
    const job = await prismaUnscoped.job.findFirstOrThrow({
      where: { workspaceId, type: "webhook.deliver" },
      orderBy: { createdAt: "desc" },
    });
    expect(job.status).toBe("dead");
  });

  it("rejects non-HTTP and cloud metadata destinations", async () => {
    const ftp = await request(admin, "/api/automation/endpoints", {
      method: "POST",
      json: { name: "FTP", kind: "webhook", url: "ftp://example.com/hook" },
    });
    expect(ftp.status).toBe(400);

    const metadata = await request(admin, "/api/automation/endpoints", {
      method: "POST",
      json: { name: "Metadata", kind: "webhook", url: "http://169.254.169.254/latest/meta-data" },
    });
    expect(metadata.status).toBe(400);
  });
});

describe("SSRF protection", () => {
  it("classifies private, link-local and reserved addresses as blocked", () => {
    for (const address of [
      "10.20.30.40",
      "172.16.5.4",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "::ffff:a00:1",
    ]) {
      expect(isBlockedOutboundAddress(address)).toBe(true);
    }
    expect(isBlockedOutboundAddress("8.8.8.8")).toBe(false);
    // The test fixture receiver runs on loopback, which tests explicitly allow.
    expect(isBlockedOutboundAddress("127.0.0.1")).toBe(false);
  });

  it("refuses to store a private destination", async () => {
    for (const url of [
      "http://10.20.30.40/hook",
      "http://192.168.1.10/hook",
      "http://172.16.0.9/hook",
      "http://[fd00::1]/hook",
      "http://hooks.internal/hook",
    ]) {
      const response = await request(admin, "/api/automation/endpoints", {
        method: "POST",
        json: { name: `Private ${url}`, kind: "webhook", url },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("not allowed");
    }
  });

  it("re-checks the destination after a redirect", async () => {
    const created = await createEndpoint("Redirect", "/redirect-private", ["contact.created"]);
    const result = await apiJson<{
      delivered: boolean;
      status: string;
      error: string | null;
    }>(admin, `/api/automation/endpoints/${created.endpoint.id}/test`, { method: "POST" });
    expect(result.delivered).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error ?? "").toContain("not allowed");
    // Only the first hop is reached; the private redirect target is never contacted.
    expect(requestsFor("/redirect-private").length).toBe(1);
  });
});

describe("calendar feed", () => {
  it("issues a read-only ICS feed and revokes it", async () => {
    const issued = await apiJson<{ url: string; token: string }>(admin, "/api/automation/calendar", {
      method: "POST",
      json: {},
    });
    expect(issued.url.startsWith("/api/calendar/feed/mcal_")).toBe(true);
    expect(issued.url.endsWith(".ics")).toBe(true);

    const feed = await request(null, issued.url);
    expect(feed.status).toBe(200);
    expect(feed.headers.get("content-type")).toContain("text/calendar");
    const body = await feed.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("END:VCALENDAR");

    await apiJson(admin, "/api/automation/calendar", { method: "DELETE" });
    const revoked = await request(null, issued.url);
    expect(revoked.status).toBe(404);
  });
});
