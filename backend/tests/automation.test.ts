import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { enqueueJob, recoverStaleJobs, runJobQueue } from "../src/services/jobs";
import { installAutomationHandlers } from "../src/services/automationRuntime";
import { publishDomainEvent } from "../src/services/domainEvents";
import { dispatchDomainEvent } from "../src/services/webhooks";
import { isBlockedOutboundAddress } from "../src/lib/outboundUrl";

const ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
const startedAt = new Date();

let admin: Session;
let workspaceId: string;
let receiver: ReturnType<typeof Bun.serve>;
const received: { path: string; headers: Headers; body: string }[] = [];
const flakyByPath = new Map<string, number>();
const endpointIds: string[] = [];

type CreatedEndpoint = { endpoint: { id: string; hasSecret: boolean; eventTypes: string[] }; secret: string | null };
type DeliveryRow = { id: string; endpointId: string; status: string; attempts: number; lastError: string | null };

async function createEndpoint(
  name: string,
  path: string,
  eventTypes: string[],
  kind: "webhook" | "slack" | "teams" = "webhook",
): Promise<CreatedEndpoint> {
  const result = await apiJson<CreatedEndpoint>(admin, "/api/automation/endpoints", {
    method: "POST",
    json: {
      name: `${name} ${run}`,
      kind,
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

/** Keeps contact-event fan-out focused on the endpoints a test is asserting. */
async function onlyEndpoints(ids: string[]) {
  await prismaUnscoped.webhookEndpoint.updateMany({
    where: { workspaceId, id: { notIn: ids } },
    data: { enabled: false },
  });
}

async function restoreAllEndpoints() {
  await prismaUnscoped.webhookEndpoint.updateMany({ where: { workspaceId }, data: { enabled: true } });
}

function expectProviderPayload(kind: "slack" | "teams", body: Record<string, unknown>) {
  if (kind === "slack") {
    expect(body).toMatchObject({ unfurl_links: false });
    expect(String(body.text)).toContain("*Contact created*");
  } else {
    expect(body).toMatchObject({ "@type": "MessageCard", title: "Contact created" });
  }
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
      if (path === "/flaky" || path.startsWith("/flaky-")) {
        const attempt = (flakyByPath.get(path) ?? 0) + 1;
        flakyByPath.set(path, attempt);
        if (attempt === 1) return new Response("try again", { status: 500 });
      }
      if (path === "/never" || path.startsWith("/never-")) return new Response("nope", { status: 503 });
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

  it("rolls back the business write when the outbox insert fails", async () => {
    const email = `rollback-${run}-${crypto.randomUUID()}@brightwavesolar.example`;
    const owner = await prismaUnscoped.user.findFirstOrThrow({ where: { workspaceId } });
    await expect(
      prismaUnscoped.$transaction(async (tx) => {
        await tx.contact.create({
          data: {
            workspaceId,
            firstName: "Rollback",
            lastName: "Probe",
            email,
            city: "Sacramento",
            state: "CA",
            lifecycleStage: "Lead",
            leadStatus: "New",
            ownerId: owner.id,
          },
        });
        await publishDomainEvent(
          {
            type: "contact.created",
            aggregateType: "contact",
            aggregateId: "missing",
            payload: {},
          },
          { tx, workspaceId: `missing-${run}` },
        );
      }),
    ).rejects.toThrow();
    expect(await prismaUnscoped.contact.count({ where: { email } })).toBe(0);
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
    flakyByPath.delete("/flaky");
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

describe("Slack and Teams deliveries", () => {
  it("builds each provider payload instead of the signed webhook envelope", async () => {
    const slack = await createEndpoint("Slack shape", "/slack-shape", ["contact.created"], "slack");
    const teams = await createEndpoint("Teams shape", "/teams-shape", ["contact.created"], "teams");
    await onlyEndpoints([slack.endpoint.id, teams.endpoint.id]);
    try {
      const contact = contactJson();
      await apiJson(admin, "/api/contacts", { method: "POST", json: contact });
      await drainQueue();

      const slackRequests = requestsFor("/slack-shape");
      const teamsRequests = requestsFor("/teams-shape");
      expect(slackRequests.length).toBe(1);
      expect(teamsRequests.length).toBe(1);

      const slackRequest = slackRequests[0];
      const teamsRequest = teamsRequests[0];
      const summary = `Contact created: ${contact.firstName} ${contact.lastName}`;

      expect(slackRequest.headers.get("content-type")).toBe("application/json");
      expect(slackRequest.headers.get("x-moonlight-signature")).toBeNull();
      const slackBody = JSON.parse(slackRequest.body) as { text: string; unfurl_links: boolean };
      expect(slackBody.unfurl_links).toBe(false);
      expect(slackBody.text).toContain("*Contact created*");
      expect(slackBody.text).toContain(summary);
      expect(slackBody.text).toContain("`contact.created` · contact ");
      expect(slackBody).not.toHaveProperty("data");

      expect(teamsRequest.headers.get("x-moonlight-signature")).toBeNull();
      const teamsBody = JSON.parse(teamsRequest.body) as {
        "@type": string;
        "@context": string;
        themeColor: string;
        summary: string;
        title: string;
        text: string;
        potentialAction: unknown[];
      };
      expect(teamsBody).toMatchObject({
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        themeColor: "FF7A59",
        summary,
        title: "Contact created",
        potentialAction: [],
      });
      expect(teamsBody.text).toContain(summary);
      expect(teamsBody.text).toContain("`contact.created` · contact ");
      expect(teamsBody).not.toHaveProperty("data");

      for (const [created, entry] of [
        [slack, slackRequest],
        [teams, teamsRequest],
      ] as const) {
        const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
          where: { endpointId: created.endpoint.id },
        });
        expect(delivery.payload).toBe(entry.body);
        expect(delivery.status).toBe("succeeded");
        expect(delivery.responseStatus).toBe(200);
      }
    } finally {
      await restoreAllEndpoints();
    }
  });

  it("retries Slack and Teams with the same body and delivery id", async () => {
    const cases = [
      { kind: "slack" as const, path: "/flaky-slack", name: "Slack retry" },
      { kind: "teams" as const, path: "/flaky-teams", name: "Teams retry" },
    ];
    const created: CreatedEndpoint[] = [];
    for (const item of cases) {
      created.push(await createEndpoint(item.name, item.path, ["contact.created"], item.kind));
    }
    await onlyEndpoints(created.map((row) => row.endpoint.id));
    try {
      await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
      await drainQueue();

      for (const [index, item] of cases.entries()) {
        let delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
          where: { endpointId: created[index]!.endpoint.id },
        });
        expect(delivery.status).toBe("failed");
        expect(delivery.attempts).toBe(1);

        // Skip this delivery's backoff and let its retry run now.
        await prismaUnscoped.job.updateMany({
          where: {
            workspaceId,
            type: "webhook.deliver",
            status: "pending",
            idempotencyKey: `delivery:${delivery.id}`,
          },
          data: { runAt: new Date(0) },
        });
        await runJobQueue(new Date(), { workspaceId });

        delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({ where: { id: delivery.id } });
        expect(delivery.status).toBe("succeeded");
        expect(delivery.attempts).toBe(2);

        const attempts = requestsFor(item.path);
        expect(attempts.length).toBe(2);
        expect(attempts[0]!.headers.get("x-moonlight-delivery")).toBe(
          attempts[1]!.headers.get("x-moonlight-delivery"),
        );
        expect(attempts[0]!.body).toBe(attempts[1]!.body);

        expectProviderPayload(item.kind, JSON.parse(attempts[1]!.body) as Record<string, unknown>);
      }
    } finally {
      await restoreAllEndpoints();
    }
  });

  it("dead-letters Slack and Teams after the final failed attempt", async () => {
    const cases = [
      { kind: "slack" as const, path: "/never-slack", name: "Slack dead" },
      { kind: "teams" as const, path: "/never-teams", name: "Teams dead" },
    ];
    const created: CreatedEndpoint[] = [];
    for (const item of cases) {
      created.push(await createEndpoint(item.name, item.path, ["contact.created"], item.kind));
    }
    await onlyEndpoints(created.map((row) => row.endpoint.id));
    try {
      await apiJson(admin, "/api/contacts", { method: "POST", json: contactJson() });
      await runJobQueue(new Date(), { workspaceId });
      await prismaUnscoped.job.updateMany({
        where: { workspaceId, type: "webhook.deliver", status: "pending" },
        data: { maxAttempts: 1 },
      });
      await runJobQueue(new Date(), { workspaceId });

      for (const [index, item] of cases.entries()) {
        const delivery = await prismaUnscoped.webhookDelivery.findFirstOrThrow({
          where: { endpointId: created[index]!.endpoint.id },
        });
        expect(delivery.status).toBe("dead");
        expect(delivery.attempts).toBe(1);
        expect(delivery.lastError ?? "").toContain("503");
        expect(requestsFor(item.path).length).toBe(1);

        expectProviderPayload(item.kind, JSON.parse(delivery.payload) as Record<string, unknown>);

        const job = await prismaUnscoped.job.findFirstOrThrow({
          where: {
            workspaceId,
            type: "webhook.deliver",
            idempotencyKey: `delivery:${delivery.id}`,
          },
        });
        expect(job.status).toBe("dead");
        expect(job.lastError ?? "").toContain("503");
      }
    } finally {
      await restoreAllEndpoints();
    }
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
