import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prisma, prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { unsubscribeToken } from "../src/lib/deliverability";
import { sendOutboxEmail } from "../src/services/mailboxSender";
import { queueEmail } from "../src/services/emailOutbox";
import { runMailboxRetention } from "../src/services/mailboxRetention";
import { routeInboundConversation, runSlaMonitor } from "../src/services/mailboxRouting";
import { pollRealtimeEvents, publishWorkspaceEvent, subscribeWorkspace } from "../src/lib/events";
import {
  decryptMailboxSecret,
  encryptMailboxSecret,
  needsMailboxReencryption,
  reencryptMailboxSecret,
} from "../src/lib/mailboxCrypto";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
let server: Awaited<ReturnType<typeof getTestServer>>;
let superAdmin: Session;
let workspaceId: string;

function mailboxPayload(overrides: Record<string, unknown> = {}) {
  const local = `platform-${run}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    name: "Platform inbox",
    email: `${local}@brightwavesolar.example`,
    fromName: "Brightwave Support",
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
    ...overrides,
  };
}

async function createMailbox(overrides: Record<string, unknown> = {}) {
  const result = await apiJson<{ mailbox: { id: string; email: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: mailboxPayload(overrides),
  });
  return result.mailbox;
}

beforeAll(async () => {
  server = await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const me = await apiJson<{ user: { workspace: { id: string } } }>(superAdmin, "/api/me");
  workspaceId = me.user.workspace.id;
});

afterAll(() => {
  server.stop();
});

describe("mailbox credential rotation", () => {
  it("encrypts with a key id and still reads the legacy v1 envelope", async () => {
    const payload = encryptMailboxSecret("hunter2-legacy");
    expect(/^v2\.[a-f0-9]{8}\./.test(payload)).toBe(true);
    expect(decryptMailboxSecret(payload)).toBe("hunter2-legacy");
    expect(needsMailboxReencryption(payload)).toBe(false);
    expect(reencryptMailboxSecret(payload).rotated).toBe(false);

    // Original format: v1.<iv>.<tag>.<ciphertext> derived from the app secret.
    const secret = process.env.MAILBOX_ENCRYPTION_KEY ?? process.env.BETTER_AUTH_SECRET;
    const key = crypto.createHash("sha256").update(`${secret}:moonlight-mailbox-v1`).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update("old-secret", "utf8"), cipher.final()]);
    const legacy = `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
    expect(decryptMailboxSecret(legacy)).toBe("old-secret");
    const rotated = reencryptMailboxSecret(legacy);
    expect(rotated.rotated).toBe(true);
    expect(decryptMailboxSecret(rotated.payload)).toBe("old-secret");
  });
});

describe("mailbox OAuth", () => {
  it("stores an OAuth app and builds an authorization URL for an OAuth mailbox", async () => {
    await apiJson(superAdmin, "/api/mailboxes/oauth/google", {
      method: "PUT",
      json: { clientId: "client-id.apps.googleusercontent.com", clientSecret: "oauth-client-secret" },
    });
    const mailbox = await createMailbox({ authType: "oauth", password: undefined, oauthProvider: "google" });
    const start = await apiJson<{ url: string }>(
      superAdmin,
      `/api/mailboxes/${mailbox.id}/oauth/start?provider=google`,
    );
    const url = new URL(start.url);
    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("client-id.apps.googleusercontent.com");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    const apps = await apiJson<{ providers: { provider: string; configured: boolean }[] }>(
      superAdmin,
      "/api/mailboxes/oauth",
    );
    expect(apps.providers.find((provider) => provider.provider === "google")?.configured).toBe(true);
  });
});

describe("suppression and outbound safety", () => {
  it("lets support reply to a marketing opt-out but blocks sequence and bounced mail", async () => {
    const email = `unsub-${run}@example.com`;
    const token = unsubscribeToken(workspaceId, email);
    const response = await request(null, `/api/unsubscribe/${encodeURIComponent(token)}`);
    expect(response.status).toBe(200);
    const suppression = await prismaUnscoped.emailSuppression.findFirst({
      where: { workspaceId, email },
    });
    expect(suppression?.reason).toBe("unsubscribe");
    expect(suppression?.scope).toBe("marketing");

    const oneClickEmail = `one-click-${run}@example.com`;
    const oneClickToken = unsubscribeToken(workspaceId, oneClickEmail);
    const oneClick = await request(null, `/api/unsubscribe/${encodeURIComponent(oneClickToken)}`, {
      method: "POST",
    });
    expect(oneClick.status).toBe(204);
    const oneClickSuppression = await prismaUnscoped.emailSuppression.findFirst({
      where: { workspaceId, email: oneClickEmail },
    });
    expect(oneClickSuppression?.reason).toBe("unsubscribe");

    const mailbox = await createMailbox();
    // A support reply is transactional, so an opt-out from marketing must not block it.
    const reply = await request(superAdmin, "/api/outbox", {
      method: "POST",
      json: { mailboxId: mailbox.id, toEmail: email, subject: "Your ticket", body: "We can help" },
    });
    expect(reply.status).toBe(201);

    const sequence = await runWithWorkspace(workspaceId, () =>
      queueEmail({
        mailboxId: mailbox.id,
        toEmail: email,
        subject: "Product news",
        body: "Marketing sequence",
        kind: "sequence",
      }),
    );
    expect(sequence?.status).toBe("blocked");
    expect(sequence?.blockedReason).toContain("Suppressed");

    // A hard bounce blocks every send, including transactional replies.
    await prismaUnscoped.emailSuppression.update({
      where: { workspaceId_email: { workspaceId, email } },
      data: { reason: "bounce", scope: "all" },
    });
    const blocked = await request(superAdmin, "/api/outbox", {
      method: "POST",
      json: { mailboxId: mailbox.id, toEmail: email, subject: "Hello", body: "Blocked" },
    });
    expect(blocked.status).toBe(400);
    expect(((await blocked.json()) as { error?: string }).error).toContain("Suppressed");
  });

  it("carries cc and bcc recipients through to the transport", async () => {
    const mailbox = await createMailbox();
    const queued = await apiJson<{ email: { id: string; ccEmails: string | null; bccEmails: string | null } }>(
      superAdmin,
      "/api/outbox",
      {
        method: "POST",
        json: {
          mailboxId: mailbox.id,
          toEmail: "primary@example.com",
          ccEmails: ["cc@example.com"],
          bccEmails: "bcc@example.com",
          subject: "With recipients",
          body: "Hello",
        },
      },
    );
    expect(JSON.parse(queued.email.ccEmails ?? "[]")).toEqual(["cc@example.com"]);
    expect(JSON.parse(queued.email.bccEmails ?? "[]")).toEqual(["bcc@example.com"]);

    let deliveredCc: string[] | undefined;
    let deliveredBcc: string[] | undefined;
    const sent = await runWithWorkspace(workspaceId, () =>
      sendOutboxEmail(queued.email.id, async (_mailbox, input) => {
        deliveredCc = input.cc;
        deliveredBcc = input.bcc;
      }),
    );
    expect(sent?.status).toBe("sent");
    expect(deliveredCc).toEqual(["cc@example.com"]);
    expect(deliveredBcc).toEqual(["bcc@example.com"]);
  });
});

describe("drafts and outbound attachments", () => {
  it("saves a draft, rejects executables and links an allowed attachment", async () => {
    const mailbox = await createMailbox();
    const draft = await apiJson<{ email: { id: string; status: string } }>(superAdmin, "/api/outbox", {
      method: "POST",
      json: {
        mailboxId: mailbox.id,
        toEmail: "buyer@example.com",
        subject: "Draft subject",
        body: "Draft body",
        status: "draft",
      },
    });
    expect(draft.email.status).toBe("draft");
    const updated = await apiJson<{ email: { subject: string } }>(superAdmin, `/api/outbox/${draft.email.id}`, {
      method: "PATCH",
      json: { subject: "Updated draft" },
    });
    expect(updated.email.subject).toBe("Updated draft");

    const evil = new FormData();
    evil.append("file", new File([Buffer.from([0x4d, 0x5a, 0x90, 0x00])], "invoice.exe", { type: "application/octet-stream" }));
    const rejected = await request(superAdmin, "/api/outbox/attachments", { method: "POST", body: evil });
    expect(rejected.status).toBe(400);

    const allowed = new FormData();
    allowed.append("file", new File([Buffer.from("hello attachment")], "notes.txt", { type: "text/plain" }));
    const uploaded = await apiJson<{ attachment: { id: string } }>(superAdmin, "/api/outbox/attachments", {
      method: "POST",
      body: allowed,
    });
    const linked = await apiJson<{ email: { attachments: { id: string }[] } }>(
      superAdmin,
      `/api/outbox/${draft.email.id}`,
      { method: "PATCH", json: { attachmentIds: [uploaded.attachment.id] } },
    );
    expect(linked.email.attachments.map((attachment) => attachment.id)).toContain(uploaded.attachment.id);
  });
});

describe("routing and SLA", () => {
  it("round-robins new conversations and raises one SLA breach notification", async () => {
    const mailbox = await createMailbox({ routingStrategy: "round_robin", slaFirstResponseMinutes: 30 });
    const members = await prismaUnscoped.user.findMany({
      where: { workspaceId, role: "member", disabledAt: null },
      take: 2,
      select: { id: true },
    });
    expect(members.length).toBeGreaterThan(1);
    await prismaUnscoped.mailboxAccess.createMany({
      data: members.map((member) => ({
        workspaceId,
        mailboxId: mailbox.id,
        userId: member.id,
        accessLevel: "reply",
      })),
    });
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });

    const conversationIds: string[] = [];
    await runWithWorkspace(workspaceId, async () => {
      for (let index = 0; index < 2; index += 1) {
        const conversation = await prisma.conversation.create({
          data: {
            subject: `Routed ${index}`,
            channel: "email",
            contactId: contact.id,
            mailboxId: mailbox.id,
            lastMessageAt: new Date(),
          },
        });
        conversationIds.push(conversation.id);
        const current = await prisma.mailbox.findUniqueOrThrow({ where: { id: mailbox.id } });
        await routeInboundConversation(conversation.id, current);
      }
    });
    const assigned = await prismaUnscoped.conversation.findMany({
      where: { id: { in: conversationIds } },
      select: { assigneeId: true, slaDueAt: true },
    });
    expect(assigned.every((row) => Boolean(row.assigneeId))).toBe(true);
    expect(new Set(assigned.map((row) => row.assigneeId)).size).toBe(2);
    expect(assigned.every((row) => Boolean(row.slaDueAt))).toBe(true);

    await prismaUnscoped.conversation.update({
      where: { id: conversationIds[0] },
      data: { slaDueAt: new Date(Date.now() - 60_000), slaNotifiedAt: null },
    });
    const result = await runSlaMonitor();
    expect(result.breached).toBeGreaterThan(0);
    const breach = await prismaUnscoped.notification.findFirst({
      where: { type: "inbox_sla_breach", mailboxId: mailbox.id },
    });
    expect(Boolean(breach)).toBe(true);
  }, 30_000);
});

describe("sending limits", () => {
  it("defers a send when the mailbox hourly limit is already reached", async () => {
    const mailbox = await createMailbox({ maxPerHour: 1 });
    let delivered = false;
    const queuedId = await runWithWorkspace(workspaceId, async () => {
      await prisma.emailOutbox.create({
        data: {
          workspaceId,
          mailboxId: mailbox.id,
          toEmail: "recent@example.com",
          subject: "Earlier send",
          body: "Already sent",
          status: "sent",
          sentAt: new Date(),
          kind: "manual",
        },
      });
      const queued = await prisma.emailOutbox.create({
        data: {
          workspaceId,
          mailboxId: mailbox.id,
          toEmail: "next@example.com",
          subject: "Limited",
          body: "Should defer",
          status: "queued",
          kind: "manual",
        },
      });
      return queued.id;
    });
    const row = await runWithWorkspace(workspaceId, () =>
      sendOutboxEmail(queuedId, async () => {
        delivered = true;
      }),
    );
    expect(delivered).toBe(false);
    expect(row?.status).toBe("failed");
    expect(row?.failureType).toBe("retryable");
    expect(row?.blockedReason).toBeNull();
  });
});

describe("mailbox deletion safety", () => {
  it("refuses to delete a mailbox that still owns conversations", async () => {
    const mailbox = await createMailbox();
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    await runWithWorkspace(workspaceId, async () => {
      await prisma.conversation.create({
        data: {
          subject: "Still here",
          channel: "email",
          contactId: contact.id,
          mailboxId: mailbox.id,
          lastMessageAt: new Date(),
        },
      });
    });
    const response = await request(superAdmin, `/api/mailboxes/${mailbox.id}`, { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error?: string }).error).toContain("conversation");
    expect(await prismaUnscoped.mailbox.findUnique({ where: { id: mailbox.id } })).not.toBeNull();
  });
});

describe("conversation read audit", () => {
  it("records one view per user and conversation in five minutes", async () => {
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const conversation = await runWithWorkspace(workspaceId, async () =>
      prisma.conversation.create({
        data: { subject: "Audited", channel: "email", contactId: contact.id, lastMessageAt: new Date() },
      }),
    );
    expect((await request(superAdmin, `/api/conversations/${conversation.id}`)).status).toBe(200);
    expect((await request(superAdmin, `/api/conversations/${conversation.id}`)).status).toBe(200);
    expect((await request(superAdmin, `/api/conversations/${conversation.id}/read`, { method: "POST" })).status).toBe(200);
    const rows = await prismaUnscoped.auditLog.findMany({
      where: {
        workspaceId,
        actorId: superAdmin.userId,
        action: "conversation.viewed",
        entityId: conversation.id,
      },
    });
    expect(rows.length).toBe(1);
  });
});

describe("retention and legal hold", () => {
  it("purges expired mail but keeps conversations under legal hold", async () => {
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const old = new Date(Date.now() - 40 * 86_400_000);
    const ids = await runWithWorkspace(workspaceId, async () => {
      const normal = await prisma.conversation.create({
        data: { subject: "Expired", channel: "email", contactId: contact.id, lastMessageAt: old },
      });
      const held = await prisma.conversation.create({
        data: { subject: "Held", channel: "email", contactId: contact.id, lastMessageAt: old, legalHold: true },
      });
      const normalMessage = await prisma.message.create({
        data: {
          conversationId: normal.id,
          direction: "inbound",
          kind: "email",
          body: "Expired body",
          authorName: "Old sender",
          createdAt: old,
        },
      });
      const heldMessage = await prisma.message.create({
        data: {
          conversationId: held.id,
          direction: "inbound",
          kind: "email",
          body: "Held body",
          authorName: "Old sender",
          createdAt: old,
        },
      });
      return { normalMessage: normalMessage.id, heldMessage: heldMessage.id };
    });
    await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxRetentionDays: 30 } });
    try {
      const result = await runMailboxRetention();
      expect(result.removedMessages).toBeGreaterThan(0);
      expect(await prismaUnscoped.message.findUnique({ where: { id: ids.normalMessage } })).toBeNull();
      expect(await prismaUnscoped.message.findUnique({ where: { id: ids.heldMessage } })).not.toBeNull();
    } finally {
      await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxRetentionDays: null } });
    }
  }, 30_000);

  it("keeps an individually held message and its outbox mail while purging the rest", async () => {
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const old = new Date(Date.now() - 40 * 86_400_000);
    const created = await runWithWorkspace(workspaceId, async () => {
      const conversation = await prisma.conversation.create({
        data: { subject: "Message hold", channel: "email", contactId: contact.id, lastMessageAt: old },
      });
      const message = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "inbound",
          kind: "email",
          body: "Keep this one",
          authorName: "Old sender",
          createdAt: old,
        },
      });
      const heldOutbox = await prisma.emailOutbox.create({
        data: {
          workspaceId,
          conversationId: conversation.id,
          toEmail: "held@example.com",
          subject: "Held outbox",
          body: "Keep",
          status: "sent",
          sentAt: old,
          createdAt: old,
        },
      });
      const normalOutbox = await prisma.emailOutbox.create({
        data: {
          workspaceId,
          toEmail: "purge@example.com",
          subject: "Old outbox",
          body: "Remove",
          status: "sent",
          sentAt: old,
          createdAt: old,
        },
      });
      return { conversationId: conversation.id, messageId: message.id, heldOutbox: heldOutbox.id, normalOutbox: normalOutbox.id };
    });

    const hold = await request(
      superAdmin,
      `/api/conversations/${created.conversationId}/messages/${created.messageId}/legal-hold`,
      { method: "PATCH", json: { legalHold: true } },
    );
    expect(hold.status).toBe(200);
    await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxRetentionDays: 30 } });
    try {
      const result = await runMailboxRetention();
      expect(result.removedOutbox).toBeGreaterThan(0);
      expect(await prismaUnscoped.message.findUnique({ where: { id: created.messageId } })).not.toBeNull();
      expect(await prismaUnscoped.emailOutbox.findUnique({ where: { id: created.heldOutbox } })).not.toBeNull();
      expect(await prismaUnscoped.emailOutbox.findUnique({ where: { id: created.normalOutbox } })).toBeNull();
    } finally {
      await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxRetentionDays: null } });
    }
  }, 30_000);
});

describe("realtime fan-out", () => {
  it("delivers an event once on the replica that published it", async () => {
    const seen: string[] = [];
    const unsubscribe = subscribeWorkspace(
      workspaceId,
      (event) => {
        if (event === "test.once") seen.push(event);
      },
      () => undefined,
      { userId: superAdmin.userId, role: superAdmin.role },
    );
    try {
      await publishWorkspaceEvent(workspaceId, "test.once", { ok: true });
      await pollRealtimeEvents(new Date());
      expect(seen.length).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});

describe("outbox policy", () => {
  it("saves a draft to a suppressed address but still blocks sending it", async () => {
    const mailbox = await createMailbox();
    const email = `suppressed-draft-${run}@example.com`;
    await prismaUnscoped.emailSuppression.create({
      data: { workspaceId, email, reason: "unsubscribe" },
    });
    const draft = await apiJson<{ email: { id: string; status: string } }>(superAdmin, "/api/outbox", {
      method: "POST",
      json: { mailboxId: mailbox.id, toEmail: email, subject: "Draft", body: "Draft", status: "draft" },
    });
    expect(draft.email.status).toBe("draft");

    const send = await request(superAdmin, `/api/outbox/${draft.email.id}/send`, { method: "POST" });
    expect(send.status).toBe(400);
    const row = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: draft.email.id } });
    expect(row.status).toBe("failed");
    expect(row.blockedReason).toContain("Suppressed");
  });
});

describe("conversation merge", () => {
  it("moves queued outbox mail and messages onto the target thread", async () => {
    const mailbox = await createMailbox();
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const ids = await runWithWorkspace(workspaceId, async () => {
      const source = await prisma.conversation.create({
        data: {
          subject: "Duplicate thread",
          channel: "email",
          contactId: contact.id,
          mailboxId: mailbox.id,
          lastMessageAt: new Date(),
        },
      });
      const target = await prisma.conversation.create({
        data: {
          subject: "Canonical thread",
          channel: "email",
          contactId: contact.id,
          mailboxId: mailbox.id,
          lastMessageAt: new Date(),
        },
      });
      await prisma.message.create({
        data: {
          conversationId: source.id,
          direction: "inbound",
          kind: "email",
          body: "Duplicate body",
          authorName: "Buyer",
        },
      });
      const outbox = await prisma.emailOutbox.create({
        data: {
          workspaceId,
          mailboxId: mailbox.id,
          conversationId: source.id,
          toEmail: "buyer@example.com",
          subject: "Queued reply",
          body: "Reply",
          status: "queued",
          kind: "reply",
        },
      });
      return { sourceId: source.id, targetId: target.id, outboxId: outbox.id };
    });

    const result = await apiJson<{ conversationId: string; mergedMessages: number }>(
      superAdmin,
      `/api/conversations/${ids.sourceId}/merge`,
      { method: "POST", json: { targetId: ids.targetId } },
    );
    expect(result.conversationId).toBe(ids.targetId);
    expect(result.mergedMessages).toBe(1);
    expect(await prismaUnscoped.conversation.findUnique({ where: { id: ids.sourceId } })).toBeNull();
    const outbox = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: ids.outboxId } });
    expect(outbox.conversationId).toBe(ids.targetId);
    const moved = await prismaUnscoped.message.findFirst({
      where: { conversationId: ids.targetId, body: "Duplicate body" },
    });
    expect(Boolean(moved)).toBe(true);
  }, 30_000);
});

describe("SLA notifications", () => {
  it("notifies every mailbox manager, not just the first", async () => {
    const mailbox = await createMailbox();
    const managers = await prismaUnscoped.user.findMany({
      where: { workspaceId, role: { not: "super_admin" }, disabledAt: null },
      take: 2,
      select: { id: true },
    });
    expect(managers.length).toBe(2);
    await prismaUnscoped.mailboxAccess.createMany({
      data: managers.map((manager) => ({
        workspaceId,
        mailboxId: mailbox.id,
        userId: manager.id,
        accessLevel: "manage",
      })),
    });
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const conversation = await runWithWorkspace(workspaceId, async () =>
      prisma.conversation.create({
        data: {
          subject: "Overdue thread",
          channel: "email",
          contactId: contact.id,
          mailboxId: mailbox.id,
          lastMessageAt: new Date(),
          slaDueAt: new Date(Date.now() - 60_000),
        },
      }),
    );

    await runSlaMonitor();
    const notifications = await prismaUnscoped.notification.findMany({
      where: { type: "inbox_sla_breach", link: { contains: conversation.id } },
      select: { userId: true },
    });
    expect(notifications.length).toBe(2);
    expect(new Set(notifications.map((row) => row.userId)).size).toBe(2);
  }, 30_000);
});

describe("read state", () => {
  it("marks inbound mail seen even when the mailbox is not reachable", async () => {
    const mailbox = await createMailbox({ syncReadState: false });
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const ids = await runWithWorkspace(workspaceId, async () => {
      const conversation = await prisma.conversation.create({
        data: {
          subject: "Unread thread",
          channel: "email",
          contactId: contact.id,
          mailboxId: mailbox.id,
          lastMessageAt: new Date(),
          unread: true,
        },
      });
      const message = await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "inbound",
          kind: "email",
          body: "Please read me",
          authorName: "Buyer",
        },
      });
      return { conversationId: conversation.id, messageId: message.id };
    });

    await apiJson(superAdmin, `/api/conversations/${ids.conversationId}/read`, { method: "POST", json: {} });
    const message = await prismaUnscoped.message.findUniqueOrThrow({ where: { id: ids.messageId } });
    expect(message.seenAt).not.toBeNull();
    const conversation = await prismaUnscoped.conversation.findUniqueOrThrow({
      where: { id: ids.conversationId },
    });
    expect(conversation.unread).toBe(false);
  }, 30_000);
});

describe("message search", () => {
  it("finds message bodies and links the hit to the conversation", async () => {
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const marker = `zebracorn${run}`;
    const conversationId = await runWithWorkspace(workspaceId, async () => {
      const conversation = await prisma.conversation.create({
        data: { subject: "Searchable thread", channel: "email", contactId: contact.id, lastMessageAt: new Date() },
      });
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          direction: "inbound",
          kind: "email",
          body: `Please reference ${marker} in the purchase order.`,
          subject: "Purchase order",
          fromEmail: "buyer@example.com",
          authorName: "Buyer",
        },
      });
      return conversation.id;
    });
    const results = await apiJson<{ messages: { href: string; title: string }[] }>(
      superAdmin,
      `/api/search?q=${marker}`,
    );
    expect(results.messages.length).toBeGreaterThan(0);
    expect(results.messages[0].href).toContain(conversationId);
  }, 30_000);
});
