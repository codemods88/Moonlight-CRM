import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prisma, prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { runMailboxHealthChecks } from "../src/services/mailboxHealth";
import { runSlaMonitor } from "../src/services/mailboxRouting";
import { sendAlertWebhook } from "../src/services/observability";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const MEMBER = "priya.raman@brightwavesolar.example";
const run = Date.now().toString(36);
let superAdmin: Session;
let workspaceId: string;
let userId: string;

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<boolean> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) return false;
    await Bun.sleep(20);
  }
  return true;
}

function mailboxPayload() {
  const local = `metrics-${run}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    name: "Metrics test inbox",
    email: `${local}@brightwavesolar.example`,
    fromName: "Metrics Test",
    replyTo: "",
    username: `${local}@brightwavesolar.example`,
    password: "app-password-123",
    smtpHost: "smtp.brightwavesolar.example",
    smtpPort: 587,
    smtpSecure: false,
    imapHost: "imap.brightwavesolar.example",
    imapPort: 993,
    imapSecure: true,
    folder: "INBOX",
    enabled: true,
    isDefault: false,
    syncEnabled: true,
  };
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({
    where: { id: superAdmin.userId },
    select: { workspaceId: true },
  });
  workspaceId = user.workspaceId!;
  userId = superAdmin.userId;
});

afterAll(async () => {
  await prismaUnscoped.emailOutbox.deleteMany({
    where: { workspaceId, toEmail: { contains: `metrics-${run}` } },
  });
});

describe("metrics endpoint", () => {
  it("requires a session when no metrics token is configured", async () => {
    const response = await request(null, "/api/metrics");
    expect(response.status).toBe(401);
  });

  it("rejects non-super-admin sessions", async () => {
    const member = await login(MEMBER);
    const response = await request(member, "/api/metrics");
    expect(response.status).toBe(403);
  });

  it("exposes outbox, sync, SLA and realtime gauges without customer data", async () => {
    const stamp = `metrics-${run}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const old = new Date(Date.now() - 120_000);
    const rows = await Promise.all(
      ["queued", "failed", "blocked"].map((status) =>
        prismaUnscoped.emailOutbox.create({
          data: {
            workspaceId,
            toEmail: stamp,
            subject: `Metrics ${status}`,
            body: "fixture",
            status,
            kind: "manual",
            ...(status === "failed" ? { failureType: "retryable" } : {}),
            ...(status === "queued" ? { createdAt: old } : {}),
          },
          select: { id: true },
        }),
      ),
    );

    try {
      const response = await request(superAdmin, "/api/metrics");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      const text = await response.text();
      for (const name of [
        "moonlight_outbox_emails",
        "moonlight_outbox_oldest_queued_age_seconds",
        "moonlight_mailbox_sync_stale",
        "moonlight_sla_breaches_total",
        "moonlight_sla_breaches_active",
        "moonlight_realtime_backlog_events",
      ]) {
        expect(text).toContain(`# TYPE ${name}`);
      }
      const queued = Number(
        text.match(/^moonlight_outbox_emails\{status="queued"\} (\d+)$/m)?.[1] ?? -1,
      );
      const age = Number(
        text.match(/^moonlight_outbox_oldest_queued_age_seconds (\d+)$/m)?.[1] ?? -1,
      );
      expect(queued).toBeGreaterThanOrEqual(1);
      expect(age).toBeGreaterThanOrEqual(60);
      expect(text).not.toContain(stamp);
    } finally {
      await prismaUnscoped.emailOutbox.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    }
  });

  it("accepts only the bearer token when METRICS_TOKEN is configured", async () => {
    const previous = process.env.METRICS_TOKEN;
    process.env.METRICS_TOKEN = "metrics-test-token";
    try {
      expect((await request(null, "/api/metrics")).status).toBe(401);
      expect((await request(superAdmin, "/api/metrics")).status).toBe(401);
      const authorized = await request(null, "/api/metrics", {
        headers: { Authorization: "Bearer metrics-test-token" },
      });
      expect(authorized.status).toBe(200);
      expect(await authorized.text()).toContain("moonlight_outbox_emails");
      expect(
        (
          await request(null, "/api/metrics", {
            headers: { Authorization: "Bearer wrong-token" },
          })
        ).status,
      ).toBe(401);
    } finally {
      if (previous === undefined) delete process.env.METRICS_TOKEN;
      else process.env.METRICS_TOKEN = previous;
    }
  });
});

describe("alert webhooks", () => {
  it("posts mailbox health and SLA alerts as JSON without affecting in-app notifications", async () => {
    const received: { type: string; mailboxId: string | null; metadata?: Record<string, unknown> }[] = [];
    const receiver = Bun.serve({
      port: 0,
      async fetch(req) {
        const raw = await req.text();
        try {
          received.push(JSON.parse(raw) as (typeof received)[number]);
        } catch {
          console.error("[test] invalid alert body");
          return new Response("invalid", { status: 400 });
        }
        return new Response("ok");
      },
    });
    const previous = process.env.ALERT_WEBHOOK_URL;
    process.env.ALERT_WEBHOOK_URL = `http://127.0.0.1:${receiver.port}/alerts`;
    let mailboxId: string | null = null;
    let conversationId: string | null = null;
    try {
      const mailbox = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
        method: "POST",
        json: mailboxPayload(),
      });
      mailboxId = mailbox.mailbox.id;
      await prismaUnscoped.mailbox.update({
        where: { id: mailboxId },
        data: { lastSyncAt: new Date(Date.now() - 3 * 60 * 60_000), lastSyncError: "connection refused" },
      });
      await runMailboxHealthChecks(new Date());
      expect(
        await waitFor(() =>
          received.some((event) => event.type === "mailbox_health" && event.mailboxId === mailboxId),
        ),
      ).toBe(true);
      expect(
        await prismaUnscoped.notification.count({
          where: { mailboxId, type: "mailbox_health" },
        }),
      ).toBeGreaterThan(0);

      const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
      const conversation = await runWithWorkspace(workspaceId, async () =>
        prisma.conversation.create({
          data: {
            subject: `Metrics SLA ${run}`,
            channel: "email",
            contactId: contact.id,
            mailboxId,
            assigneeId: userId,
            lastMessageAt: new Date(),
            slaDueAt: new Date(Date.now() - 60_000),
          },
          select: { id: true },
        }),
      );
      conversationId = conversation.id;
      await runSlaMonitor(new Date());
      expect(
        await waitFor(() =>
          received.some(
            (event) => event.type === "inbox_sla_breach" && event.metadata?.conversationId === conversationId,
          ),
        ),
      ).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ALERT_WEBHOOK_URL;
      else process.env.ALERT_WEBHOOK_URL = previous;
      receiver.stop(true);
      if (conversationId) {
        await prismaUnscoped.conversation.delete({ where: { id: conversationId } }).catch(() => undefined);
      }
      if (mailboxId) {
        await prismaUnscoped.notification.deleteMany({ where: { mailboxId } });
        await prismaUnscoped.mailbox.delete({ where: { id: mailboxId } }).catch(() => undefined);
      }
    }
  });

  it("returns false instead of throwing when the webhook is unreachable", async () => {
    const result = await sendAlertWebhook(
      { type: "mailbox_health", workspaceId, title: "Test" },
      { url: "http://127.0.0.1:1/unreachable", timeoutMs: 100 },
    );
    expect(result).toBe(false);
  });
});
