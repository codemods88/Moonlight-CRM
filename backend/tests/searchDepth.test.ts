import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

const run = Date.now().toString(36);
let server: Awaited<ReturnType<typeof getTestServer>>;
let superAdmin: Session;
let member: Session;
let workspaceId: string;
let accessibleMailboxId: string;
let hiddenMailboxId: string;
let accessibleConversationId: string;
let hiddenConversationId: string;
let memberNullConversationId: string;
let otherNullConversationId: string;

async function createMailbox(label: string) {
  const local = `search-${label}-${run}`;
  const result = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: `Search ${label}`,
      email: `${local}@brightwavesolar.example`,
      fromName: "Search Test",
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
    },
  });
  return result.mailbox.id;
}

type SearchResponse = {
  messages: { id: string; href: string; subtitle: string; meta: string; source?: string }[];
  outbox: { id: string; title: string; meta: string; source?: string }[];
  total: number;
};

beforeAll(async () => {
  server = await getTestServer();
  superAdmin = await login("dana.whitfield@brightwavesolar.example");
  member = await login("priya.raman@brightwavesolar.example");
  const me = await apiJson<{ user: { workspace: { id: string } } }>(superAdmin, "/api/me");
  workspaceId = me.user.workspace.id;
  accessibleMailboxId = await createMailbox("visible");
  hiddenMailboxId = await createMailbox("hidden");
  await apiJson(superAdmin, `/api/mailboxes/${accessibleMailboxId}/access`, {
    method: "PUT",
    json: { users: [{ userId: member.userId, accessLevel: "reply" }] },
  });
  await apiJson(superAdmin, `/api/settings/users/${member.userId}`, {
    method: "PATCH",
    json: { dataScope: "own" },
  });

  const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
  const conversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Visible search thread",
      channel: "email",
      contactId: contact.id,
      mailboxId: accessibleMailboxId,
      lastMessageAt: new Date(),
    },
  });
  accessibleConversationId = conversation.id;
  await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: "inbound",
      kind: "email",
      body: "visible depth marker",
      subject: "Visible thread",
      authorName: "Buyer",
    },
  });

  // Forty-five newer messages in a mailbox the member cannot see must not
  // consume the index page before access filtering is applied.
  const hiddenConversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Hidden search thread",
      channel: "email",
      contactId: contact.id,
      mailboxId: hiddenMailboxId,
      lastMessageAt: new Date(),
    },
  });
  const now = Date.now();
  await prismaUnscoped.message.createMany({
    data: Array.from({ length: 45 }, (_, index) => ({
      workspaceId,
      conversationId: hiddenConversation.id,
      direction: "inbound",
      kind: "email",
      body: `hidden depth marker ${index}`,
      subject: "Hidden depth",
      authorName: "Hidden Buyer",
      createdAt: new Date(now + index),
    })),
  });
  hiddenConversationId = hiddenConversation.id;

  // Non-mailbox conversations must follow the same owner scope as the rest of
  // the CRM. The member owns one and the Super Admin owns another.
  const memberNullConversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Member null-mailbox thread",
      channel: "email",
      contactId: contact.id,
      mailboxId: null,
      assigneeId: member.userId,
      lastMessageAt: new Date(),
    },
  });
  memberNullConversationId = memberNullConversation.id;
  await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: memberNullConversation.id,
      direction: "inbound",
      kind: "email",
      body: `nullownmarker${run}`,
      subject: "Member null thread",
      authorName: "Member Buyer",
    },
  });

  const otherNullConversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Other user null-mailbox thread",
      channel: "email",
      contactId: contact.id,
      mailboxId: null,
      assigneeId: superAdmin.userId,
      lastMessageAt: new Date(),
    },
  });
  otherNullConversationId = otherNullConversation.id;
  const otherNullMessage = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: otherNullConversation.id,
      direction: "inbound",
      kind: "email",
      body: `nullhiddenmarker${run}`,
      subject: "Other null thread",
      authorName: "Other Buyer",
    },
  });
  await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: otherNullMessage.id,
      filename: `hiddenscope${run}.pdf`,
      contentType: "application/pdf",
      size: 4,
      content: Buffer.from("%PDF"),
    },
  });

  const attachmentMessage = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: "inbound",
      kind: "email",
      body: "See the attached purchase order",
      subject: "Attachment thread",
      authorName: "Buyer",
    },
  });
  const filenameMarker = `filenamemarker${run}.pdf`;
  await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: attachmentMessage.id,
      filename: filenameMarker,
      contentType: "application/pdf",
      size: 4,
      content: Buffer.from("%PDF"),
    },
  });

  await apiJson(member, "/api/outbox", {
    method: "POST",
    json: {
      mailboxId: accessibleMailboxId,
      toEmail: "draft@example.com",
      subject: `Draft outboxmarker${run}`,
      body: "Saved but not sent",
      status: "draft",
    },
  });
  await apiJson(superAdmin, "/api/outbox", {
    method: "POST",
    json: {
      mailboxId: hiddenMailboxId,
      toEmail: "hidden@example.com",
      subject: `Hidden draft hiddendraft${run}`,
      body: "Should not be visible",
      status: "draft",
    },
  });
});

afterAll(() => {
  server.stop();
});

describe("search depth", () => {
  it("filters inaccessible mailbox hits before the row limit", async () => {
    const results = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent("depth marker")}`,
    );
    expect(results.messages.some((row) => row.href.includes(accessibleConversationId))).toBe(true);
    expect(results.messages.every((row) => !row.href.includes(hiddenConversationId))).toBe(true);
  }, 30_000);

  it("keeps non-mailbox conversations inside the member's owner scope", async () => {
    const visible = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent(`nullownmarker${run}`)}`,
    );
    expect(visible.messages.some((row) => row.href.includes(memberNullConversationId))).toBe(true);

    const hidden = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent(`nullhiddenmarker${run}`)}`,
    );
    expect(hidden.messages).toHaveLength(0);

    const hiddenAttachment = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent(`hiddenscope${run}.pdf`)}`,
    );
    expect(hiddenAttachment.messages.some((row) => row.href.includes(otherNullConversationId))).toBe(false);
  }, 30_000);

  it("matches attachment filenames against their message", async () => {
    const results = await apiJson<SearchResponse>(
      superAdmin,
      `/api/search?q=${encodeURIComponent(`filenamemarker${run}`)}`,
    );
    const hit = results.messages.find((row) => row.href.includes(accessibleConversationId));
    expect(hit).toBeTruthy();
    expect(hit?.source).toBe("attachment");
    expect(hit?.subtitle).toContain(`filenamemarker${run}.pdf`);
  }, 30_000);

  it("returns outbox and draft rows with a source marker", async () => {
    const results = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent(`outboxmarker${run}`)}`,
    );
    expect(results.outbox.length).toBe(1);
    expect(results.outbox[0].meta).toContain("Outbox");
    expect(results.outbox[0].source).toBe("draft");
    expect(results.total).toBeGreaterThanOrEqual(1);

    const hidden = await apiJson<SearchResponse>(
      member,
      `/api/search?q=${encodeURIComponent(`hiddendraft${run}`)}`,
    );
    expect(hidden.outbox).toHaveLength(0);
  }, 30_000);

  it("keeps the original response keys for an empty query", async () => {
    const response = await request(superAdmin, "/api/search?q=");
    expect(response.status).toBe(200);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(Array.isArray(payload.messages)).toBe(true);
    expect(Array.isArray(payload.outbox)).toBe(true);
    expect(payload.total).toBe(0);
  });
});
