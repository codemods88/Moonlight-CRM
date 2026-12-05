import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { queueEmail } from "../src/services/emailOutbox";
import { mailboxRateLimit } from "../src/services/mailboxPolicy";
import {
  classifyDeliveryFailure,
  recoverStaleOutboxSends,
  sendOutboxEmail,
} from "../src/services/mailboxSender";
import { runOutboxQueue } from "../src/services/outboxScheduler";
import { apiJson, getTestServer, login, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
const toEmail = `durability.${run}@example.com`;

let superAdmin: Session;
let workspaceId: string;
let mailboxId: string;

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  workspaceId = user.workspaceId!;
  await prismaUnscoped.workspace.update({
    where: { id: workspaceId },
    data: { mailboxSendMode: "approval" },
  });
  const mailbox = await prismaUnscoped.mailbox.create({
    data: {
      workspaceId,
      name: "Durability test",
      email: `durability.${run}@brightwavesolar.example`,
      fromName: "Durability Test",
      username: `durability.${run}@brightwavesolar.example`,
      passwordCiphertext: "v1.test",
      smtpHost: "smtp.brightwavesolar.example",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "imap.brightwavesolar.example",
      imapPort: 993,
      imapSecure: true,
      enabled: true,
      isDefault: false,
    },
  });
  mailboxId = mailbox.id;
});

afterAll(async () => {
  await prismaUnscoped.emailOutbox.deleteMany({ where: { workspaceId, toEmail } }).catch(() => undefined);
  await prismaUnscoped.mailbox.delete({ where: { id: mailboxId } }).catch(() => undefined);
  await prismaUnscoped.workspace
    .update({ where: { id: workspaceId }, data: { mailboxSendMode: "approval" } })
    .catch(() => undefined);
});

describe("outbox durability", () => {
  it("returns the existing row for a repeated dedupe key", async () => {
    const dedupeKey = `outbox-duplicate:${run}`;
    const input = {
      toEmail,
      subject: "Duplicate check",
      body: "Only one row should exist.",
      mailboxId,
      kind: "manual" as const,
      dedupeKey,
    };
    const first = await runWithWorkspace(workspaceId, () => queueEmail(input));
    const second = await runWithWorkspace(workspaceId, () => queueEmail(input));
    expect(second.id).toBe(first.id);
    expect(
      await prismaUnscoped.emailOutbox.count({ where: { workspaceId, dedupeKey } }),
    ).toBe(1);
  });

  it("does not deliver a sent row twice", async () => {
    const row = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: "Idempotent send",
        body: "Send once.",
        kind: "manual",
        status: "queued",
      },
    });
    let deliveries = 0;
    const deliver = async () => {
      deliveries += 1;
    };

    const first = await runWithWorkspace(workspaceId, () => sendOutboxEmail(row.id, deliver));
    expect(first?.status).toBe("sent");
    expect(deliveries).toBe(1);

    const second = await runWithWorkspace(workspaceId, () => sendOutboxEmail(row.id, deliver));
    expect(second?.status).toBe("sent");
    expect(deliveries).toBe(1);
    expect(first?.rfcMessageId ?? null).toBe(second?.rfcMessageId ?? null);
  });

  it("retries transient failures with a future next attempt", async () => {
    const row = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: "Transient failure",
        body: "Try again later.",
        kind: "manual",
        status: "queued",
      },
    });
    let deliveries = 0;
    const deliver = async () => {
      deliveries += 1;
      throw Object.assign(new Error("Connection timed out"), { code: "ETIMEDOUT" });
    };

    await expect(runWithWorkspace(workspaceId, () => sendOutboxEmail(row.id, deliver))).rejects.toThrow();
    const failed = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(failed.status).toBe("failed");
    expect(failed.failureType).toBe("retryable");
    expect(failed.attempts).toBe(1);
    expect(failed.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());

    const skipped = await runWithWorkspace(workspaceId, () => sendOutboxEmail(row.id, deliver));
    expect(skipped?.status).toBe("failed");
    expect(deliveries).toBe(1);
  });

  it("marks permanent SMTP failures without scheduling a retry", async () => {
    const row = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: "Permanent failure",
        body: "This recipient was rejected.",
        kind: "manual",
        status: "queued",
      },
    });
    const deliver = async () => {
      throw Object.assign(new Error("550 mailbox unavailable"), { responseCode: 550 });
    };
    const classification = classifyDeliveryFailure(
      Object.assign(new Error("550 mailbox unavailable"), { responseCode: 550 }),
    );
    expect(classification.retryable).toBe(false);

    await expect(runWithWorkspace(workspaceId, () => sendOutboxEmail(row.id, deliver))).rejects.toThrow();
    const failed = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(failed.status).toBe("failed");
    expect(failed.failureType).toBe("permanent");
    expect(failed.nextAttemptAt).toBeNull();
  });

  it("recovers stale sending rows for review instead of blindly resending", async () => {
    const row = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: "Interrupted send",
        body: "The process stopped mid-send.",
        kind: "manual",
        status: "sending",
        attempts: 1,
        lastAttemptAt: new Date(Date.now() - 60 * 60_000),
      },
    });
    const recovered = await runWithWorkspace(workspaceId, () => recoverStaleOutboxSends());
    expect(recovered.count).toBeGreaterThan(0);
    const updated = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.status).toBe("failed");
    expect(updated.failureType).toBe("retryable");
    expect(updated.nextAttemptAt).toBeNull();
    expect(updated.error).toContain("Verify delivery");
  });

  it("honours the Idempotency-Key on the manual outbox endpoint", async () => {
    const first = await apiJson<{ email: { id: string } }>(superAdmin, "/api/outbox", {
      method: "POST",
      headers: { "Idempotency-Key": `manual-${run}` },
      json: {
        toEmail,
        subject: "HTTP duplicate check",
        body: "One row for this key.",
        mailboxId,
      },
    });
    const second = await apiJson<{ email: { id: string } }>(superAdmin, "/api/outbox", {
      method: "POST",
      headers: { "Idempotency-Key": `manual-${run}` },
      json: {
        toEmail,
        subject: "HTTP duplicate check",
        body: "One row for this key.",
        mailboxId,
      },
    });
    expect(second.email.id).toBe(first.email.id);
  });

  it("sends transactional mail before an older sequence backlog", async () => {
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "automatic" },
    });
    const sequence = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: `Priority sequence ${run}`,
        body: "Marketing first in creation order, but not send order.",
        kind: "sequence",
        status: "queued",
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    const manual = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: `Priority manual ${run}`,
        body: "A person is waiting on this one.",
        kind: "manual",
        status: "queued",
      },
    });
    const order: string[] = [];
    await runOutboxQueue(new Date(), async (_mailbox, input) => {
      order.push(input.subject);
    });
    expect(order.indexOf(manual.subject)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(sequence.subject)).toBeGreaterThan(order.indexOf(manual.subject));
    expect((await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe("sent");
    expect((await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: sequence.id } })).status).toBe("sent");
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "approval" },
    });
  });

  it("gives a quiet mailbox a slot instead of draining one mailbox backlog", async () => {
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "automatic" },
    });
    const otherMailbox = await prismaUnscoped.mailbox.create({
      data: {
        workspaceId,
        name: "Quiet mailbox",
        email: `quiet.${run}@brightwavesolar.example`,
        fromName: "Quiet Mailbox",
        username: `quiet.${run}@brightwavesolar.example`,
        passwordCiphertext: "v1.test",
        smtpHost: "smtp.brightwavesolar.example",
        smtpPort: 587,
        smtpSecure: false,
        imapHost: "imap.brightwavesolar.example",
        imapPort: 993,
        imapSecure: true,
        enabled: true,
        isDefault: false,
      },
    });
    // More than one full batch is waiting on the busy mailbox, all older than
    // the single message on the quiet mailbox.
    await prismaUnscoped.emailOutbox.createMany({
      data: Array.from({ length: 30 }, (_, index) => ({
        workspaceId,
        mailboxId,
        toEmail,
        subject: `Busy ${run} ${index}`,
        body: "Backlog message.",
        kind: "sequence",
        status: "queued",
        createdAt: new Date(Date.now() - 120_000 + index),
      })),
    });
    const quiet = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId: otherMailbox.id,
        toEmail,
        subject: `Quiet ${run}`,
        body: "This mailbox should not starve.",
        kind: "sequence",
        status: "queued",
      },
    });
    const seen: string[] = [];
    await runOutboxQueue(new Date(), async (_mailbox, input) => {
      seen.push(input.subject);
    });
    expect(seen).toContain(quiet.subject);
    expect((await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: quiet.id } })).status).toBe("sent");
    await prismaUnscoped.emailOutbox.deleteMany({ where: { mailboxId: otherMailbox.id } });
    await prismaUnscoped.mailbox.delete({ where: { id: otherMailbox.id } });
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "approval" },
    });
  });

  it("counts in-flight sending rows toward the hourly limit", async () => {
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const sent = await prismaUnscoped.emailOutbox.count({
      where: { mailboxId, status: "sent", sentAt: { gte: hourAgo } },
    });
    const inFlight = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: `In flight ${run}`,
        body: "Another worker is sending this right now.",
        kind: "manual",
        status: "sending",
        attempts: 1,
        lastAttemptAt: new Date(),
      },
    });
    const result = await runWithWorkspace(workspaceId, () =>
      mailboxRateLimit(mailboxId, { maxPerHour: sent + 1, maxPerDay: null }),
    );
    expect(result.limited).toBe(true);
    expect(result.reason).toContain("hourly limit");
    await prismaUnscoped.emailOutbox.delete({ where: { id: inFlight.id } });
  });

  it("processes queued automatic rows through the durable worker", async () => {
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "automatic" },
    });
    const row = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        toEmail,
        subject: "Worker pickup",
        body: "This row is picked up from the database.",
        kind: "manual",
        status: "queued",
      },
    });
    let deliveries = 0;
    const result = await runOutboxQueue(new Date(), async () => {
      deliveries += 1;
    });
    const updated = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(result.attempted).toBeGreaterThan(0);
    expect(deliveries).toBeGreaterThan(0);
    expect(updated.status).toBe("sent");
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "approval" },
    });
  });
});
