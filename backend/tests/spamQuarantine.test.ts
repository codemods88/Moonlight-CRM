import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import type { AppEnv } from "../src/lib/http";
import quarantine from "../src/routes/quarantine";
import {
  classifyInboundSpam,
  normalizeBlockEntry,
  parseSpamBlocklist,
  senderMatchesBlocklist,
} from "../src/services/mailboxSpam";
import { apiJson, login, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const MEMBER = "priya.raman@brightwavesolar.example";
const run = Date.now().toString(36);

let superAdmin: Session;
let member: Session;
let workspaceId: string;
let mailboxA: { id: string; email: string };
let mailboxB: { id: string; email: string };
let contactId: string;
let releaseMessageId: string;
let releaseConversationId: string;
let heldMessageId: string;
let heldConversationId: string;
let deleteMessageId: string;
let deleteConversationId: string;

async function createMailbox(label: string) {
  const local = `spam-${run}-${label}`;
  const result = await apiJson<{ mailbox: { id: string; email: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: `Spam ${label}`,
      email: `${local}@brightwavesolar.example`,
      fromName: "Spam Review",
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
      syncEnabled: false,
    },
  });
  return result.mailbox;
}

async function createQuarantinedThread(mailboxId: string, label: string, legalHold = false) {
  const conversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: `Quarantine ${label} ${run}`,
      channel: "email",
      status: "spam",
      contactId,
      mailboxId,
      externalThreadId: `<spam-${label}-${run}@example.com>`,
      lastMessageAt: new Date(),
      legalHold,
    },
  });
  const message = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: "inbound",
      kind: "email",
      body: `Quarantined body ${label}`,
      authorName: "Spam Sender",
      subject: `Quarantine ${label} ${run}`,
      fromEmail: `spam-${label}@example.net`,
      toEmail: mailboxA.email,
      externalId: `<spam-message-${label}-${run}@example.com>`,
      spamScore: 9,
      spamStatus: "quarantined",
      spamDetail: "Spam score 9 reached the quarantine threshold of 6.",
      status: "sent",
      legalHold,
    },
  });
  return { conversation, message };
}

async function routeRequest(userId: string, path: string, init: RequestInit = {}) {
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.workspaceId) throw new Error("Test user has no workspace.");
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("sessionUser", { user, sessionId: "" });
    return runWithWorkspace(user.workspaceId as string, next);
  });
  app.route("/", quarantine);
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  return app.request(path, { ...init, headers });
}

beforeAll(async () => {
  superAdmin = await login(SUPER_ADMIN);
  member = await login(MEMBER);
  const me = await apiJson<{ user: { workspace: { id: string } } }>(superAdmin, "/api/me");
  workspaceId = me.user.workspace.id;
  mailboxA = await createMailbox("a");
  mailboxB = await createMailbox("b");

  const contact = await prismaUnscoped.contact.create({
    data: {
      workspaceId,
      firstName: "Spam",
      lastName: "Sender",
      email: `spam-contact-${run}@example.net`,
      city: "",
      state: "",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: superAdmin.userId,
    },
  });
  contactId = contact.id;

  await prismaUnscoped.mailboxAccess.create({
    data: {
      workspaceId,
      mailboxId: mailboxA.id,
      userId: member.userId,
      accessLevel: "manage",
    },
  });

  const release = await createQuarantinedThread(mailboxA.id, "release");
  releaseMessageId = release.message.id;
  releaseConversationId = release.conversation.id;

  const held = await createQuarantinedThread(mailboxB.id, "held", true);
  heldMessageId = held.message.id;
  heldConversationId = held.conversation.id;

  const deleted = await createQuarantinedThread(mailboxA.id, "delete");
  deleteMessageId = deleted.message.id;
  deleteConversationId = deleted.conversation.id;
  await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: deleted.message.id,
      filename: "payload.txt",
      contentType: "text/plain",
      size: 7,
      content: Buffer.from("payload"),
      scanStatus: "clean",
    },
  });
});

afterAll(async () => {
  await prismaUnscoped.mailboxAttachment.deleteMany({
    where: { messageId: deleteMessageId },
  }).catch(() => undefined);
  await prismaUnscoped.message.deleteMany({
    where: { id: { in: [releaseMessageId, heldMessageId, deleteMessageId] } },
  }).catch(() => undefined);
  await prismaUnscoped.conversation.deleteMany({
    where: { id: { in: [releaseConversationId, heldConversationId, deleteConversationId] } },
  }).catch(() => undefined);
  await prismaUnscoped.mailboxAccess.deleteMany({
    where: { workspaceId, mailboxId: mailboxA.id, userId: member.userId },
  });
  await prismaUnscoped.contact.deleteMany({ where: { id: contactId } }).catch(() => undefined);
  await prismaUnscoped.mailbox.deleteMany({
    where: { id: { in: [mailboxA.id, mailboxB.id] } },
  });
});

describe("spam blocklist and classification", () => {
  it("normalizes addresses and domains and drops duplicates or malformed entries", () => {
    expect(normalizeBlockEntry("Sales@Example.COM")).toBe("sales@example.com");
    expect(normalizeBlockEntry("Example.COM")).toBe("@example.com");
    expect(normalizeBlockEntry("@Example.COM")).toBe("@example.com");
    expect(() => normalizeBlockEntry("https://example.com")).toThrow();
    expect(() => normalizeBlockEntry("not a domain")).toThrow();

    const entries = parseSpamBlocklist(
      JSON.stringify(["Sales@Example.com", "sales@example.com", "@example.net", "bad entry", 42]),
    );
    expect(entries).toEqual(["sales@example.com", "@example.net"]);
    expect(parseSpamBlocklist("not-json")).toEqual([]);
  });

  it("matches exact senders and whole domains only", () => {
    expect(senderMatchesBlocklist("sales@example.com", ["sales@example.com"])).toBe(
      "sales@example.com",
    );
    expect(senderMatchesBlocklist("anyone@example.net", ["@example.net"])).toBe("@example.net");
    expect(senderMatchesBlocklist("anyone@notexample.net", ["@example.net"])).toBeNull();
    expect(senderMatchesBlocklist("other@example.com", ["sales@example.com"])).toBeNull();
  });

  it("quarantines blocklisted senders and scores at the threshold", () => {
    const blocked = classifyInboundSpam({
      base: { score: 0, status: "clean" },
      fromEmail: "sales@example.com",
      blocklist: ["sales@example.com"],
      threshold: 6,
    });
    expect(blocked.status).toBe("quarantined");
    expect(blocked.matchedBlock).toBe("sales@example.com");
    expect(blocked.detail).toContain("Blocked sender");

    expect(
      classifyInboundSpam({
        base: { score: 5, status: "suspicious" },
        fromEmail: "person@elsewhere.example",
        blocklist: [],
        threshold: 6,
      }).status,
    ).toBe("suspicious");
    expect(
      classifyInboundSpam({
        base: { score: 6, status: "suspicious" },
        fromEmail: "person@elsewhere.example",
        blocklist: [],
        threshold: 6,
      }).status,
    ).toBe("quarantined");
    expect(
      classifyInboundSpam({
        base: { score: 10, status: "suspicious" },
        fromEmail: "person@elsewhere.example",
        blocklist: [],
        threshold: 99,
      }).status,
    ).toBe("quarantined");
  });
});

describe("mailbox quarantine route", () => {
  it("lists only mailboxes the reviewer can manage", async () => {
    const response = await routeRequest(member.userId, "/mailbox-quarantine");
    expect(response.status).toBe(200);
    const data = (await response.json()) as { messages: { id: string; conversation: { mailboxId: string } }[] };
    expect(data.messages.map((row) => row.id).sort()).toEqual([releaseMessageId, deleteMessageId].sort());
    expect(data.messages.every((row) => row.conversation.mailboxId === mailboxA.id)).toBe(true);

    const hidden = await routeRequest(member.userId, `/mailbox-quarantine?mailboxId=${mailboxB.id}`);
    expect(hidden.status).toBe(404);

    const superAdminRows = await routeRequest(superAdmin.userId, "/mailbox-quarantine");
    const all = (await superAdminRows.json()) as { messages: { id: string }[] };
    expect(all.messages.map((row) => row.id)).toContain(heldMessageId);
  });

  it("hides spam conversations and quarantined messages from the real inbox and search routes", async () => {
    const list = await apiJson<{ conversations: { id: string }[] }>(superAdmin, "/api/conversations");
    expect(list.conversations.some((row) => row.id === deleteConversationId)).toBe(false);

    const detail = await apiJson<{ conversation: { messages: { id: string }[] } }>(
      superAdmin,
      `/api/conversations/${deleteConversationId}`,
    );
    expect(detail.conversation.messages.some((row) => row.id === deleteMessageId)).toBe(false);

    const search = await apiJson<{ messages: { id: string }[] }>(
      superAdmin,
      `/api/search?q=${encodeURIComponent(`Quarantined body delete`)}`,
    );
    expect(search.messages.some((row) => row.id === deleteMessageId)).toBe(false);
  });

  it("releases a message into the inbox without resetting userModified", async () => {
    const response = await routeRequest(
      member.userId,
      `/mailbox-quarantine/${releaseMessageId}/release`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    const message = await prismaUnscoped.message.findUniqueOrThrow({ where: { id: releaseMessageId } });
    expect(message.spamStatus).toBe("clean");
    expect(message.spamDetail).toBeNull();
    const conversation = await prismaUnscoped.conversation.findUniqueOrThrow({
      where: { id: releaseConversationId },
    });
    expect(conversation.status).toBe("open");
    expect(conversation.unread).toBe(true);
    expect(conversation.userModified).toBe(false);
  });

  it("does not let a reviewer release another mailbox's message", async () => {
    const response = await routeRequest(
      member.userId,
      `/mailbox-quarantine/${heldMessageId}/release`,
      { method: "POST" },
    );
    expect(response.status).toBe(404);
  });

  it("refuses to delete a message under legal hold", async () => {
    const response = await routeRequest(superAdmin.userId, `/mailbox-quarantine/${heldMessageId}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(409);
    expect(await prismaUnscoped.message.count({ where: { id: heldMessageId } })).toBe(1);
  });

  it("deletes the message, attachments and an empty spam conversation", async () => {
    const response = await routeRequest(superAdmin.userId, `/mailbox-quarantine/${deleteMessageId}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(await prismaUnscoped.message.count({ where: { id: deleteMessageId } })).toBe(0);
    expect(
      await prismaUnscoped.mailboxAttachment.count({ where: { messageId: deleteMessageId } }),
    ).toBe(0);
    expect(await prismaUnscoped.conversation.count({ where: { id: deleteConversationId } })).toBe(0);
  });
});
