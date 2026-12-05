import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { recoverStaleOutboxSends, sendOutboxEmail } from "../src/services/mailboxSender";
import { runOutboxQueue } from "../src/services/outboxScheduler";
import { apiJson, getTestServer, login, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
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
      name: "Send durability",
      email: `send-durability.${run}@brightwavesolar.example`,
      fromName: "Send Durability",
      username: `send-durability.${run}@brightwavesolar.example`,
      passwordCiphertext: "v1.test",
      smtpHost: "smtp.brightwavesolar.example",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "imap.brightwavesolar.example",
      imapPort: 993,
      imapSecure: true,
      enabled: true,
      isDefault: true,
    },
  });
  mailboxId = mailbox.id;
});

afterAll(async () => {
  const rows = await prismaUnscoped.emailOutbox.findMany({
    where: { workspaceId, mailboxId },
    select: { id: true },
  });
  await prismaUnscoped.emailSendAttempt.deleteMany({
    where: { outboxId: { in: rows.map((row) => row.id) } },
  });
  await prismaUnscoped.emailOutbox.deleteMany({ where: { workspaceId, mailboxId } });
  await prismaUnscoped.mailbox.delete({ where: { id: mailboxId } }).catch(() => undefined);
  await prismaUnscoped.workspace
    .update({ where: { id: workspaceId }, data: { mailboxSendMode: "approval" } })
    .catch(() => undefined);
});

async function createOutbox(overrides: Record<string, unknown> = {}) {
  return prismaUnscoped.emailOutbox.create({
    data: {
      workspaceId,
      mailboxId,
      toEmail: `recipient.${run}@example.com`,
      subject: "Durability",
      body: "Hello",
      kind: "manual",
      status: "queued",
      ...overrides,
    },
  });
}

describe("send attempts", () => {
  it("journals an accepted attempt before marking the row sent", async () => {
    const row = await createOutbox({ subject: "Journal accepted" });
    const sent = await runWithWorkspace(workspaceId, () =>
      sendOutboxEmail(row.id, async () => undefined),
    );
    expect(sent?.status).toBe("sent");
    const attempt = await prismaUnscoped.emailSendAttempt.findFirstOrThrow({
      where: { outboxId: row.id },
    });
    expect(attempt.status).toBe("accepted");
    expect(attempt.finishedAt).not.toBeNull();
  });

  it("marks an interrupted send with a started journal as uncertain, never retryable", async () => {
    const row = await createOutbox({
      subject: "Uncertain",
      status: "sending",
      attempts: 1,
      lastAttemptAt: new Date(Date.now() - 60 * 60_000),
      rfcMessageId: `<uncertain.${run}@example.com>`,
    });
    await prismaUnscoped.emailSendAttempt.create({
      data: {
        workspaceId,
        outboxId: row.id,
        attempt: 1,
        messageId: `<uncertain.${run}@example.com>`,
        status: "started",
      },
    });
    const result = await runWithWorkspace(workspaceId, () => recoverStaleOutboxSends());
    expect(result.count).toBeGreaterThanOrEqual(1);
    const recovered = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(recovered.status).toBe("failed");
    expect(recovered.failureType).toBe("uncertain");
    expect(recovered.nextAttemptAt).toBeNull();
    expect(recovered.error).toContain("uncertain");
    const attempt = await prismaUnscoped.emailSendAttempt.findFirstOrThrow({
      where: { outboxId: row.id },
    });
    expect(attempt.status).toBe("uncertain");
  });

  it("keeps a pre-SMTP crash retryable when no attempt was journaled", async () => {
    const row = await createOutbox({
      subject: "Pre-SMTP crash",
      status: "sending",
      attempts: 1,
      lastAttemptAt: new Date(Date.now() - 60 * 60_000),
    });
    await runWithWorkspace(workspaceId, () => recoverStaleOutboxSends());
    const recovered = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(recovered.status).toBe("failed");
    expect(recovered.failureType).toBe("retryable");
  });
});

describe("scheduled send", () => {
  it("stores a future schedule and leaves it queued", async () => {
    const scheduledAt = new Date(Date.now() + 60 * 60_000);
    const result = await apiJson<{ email: { status: string; scheduledAt: string | null } }>(
      superAdmin,
      "/api/outbox",
      {
        method: "POST",
        json: {
          mailboxId,
          toEmail: `scheduled.${run}@example.com`,
          subject: "Scheduled",
          body: "Later",
          scheduledAt: scheduledAt.toISOString(),
        },
      },
    );
    expect(result.email.status).toBe("queued");
    expect(result.email.scheduledAt).not.toBeNull();
  });

  it("sends a due scheduled row even in approval mode", async () => {
    const row = await createOutbox({
      subject: "Approval schedule",
      scheduledAt: new Date(Date.now() - 60_000),
    });
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "approval" },
    });
    await runOutboxQueue(new Date(), async () => undefined);
    const sent = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(sent.status).toBe("sent");
  });

  it("does not send before scheduledAt and sends after it", async () => {
    const scheduledAt = new Date(Date.now() + 60 * 60_000);
    const row = await createOutbox({ subject: "Scheduled queue", scheduledAt });
    await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data: { mailboxSendMode: "automatic" },
    });
    let deliveries = 0;
    const deliver = async () => {
      deliveries += 1;
    };
    await runOutboxQueue(new Date(), deliver);
    const early = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(early.status).toBe("queued");
    expect(early.attempts).toBe(0);

    await runOutboxQueue(new Date(Date.now() + 2 * 60 * 60_000), deliver);
    const due = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(due.status).toBe("sent");
    expect(deliveries).toBeGreaterThan(0);
  });
});
