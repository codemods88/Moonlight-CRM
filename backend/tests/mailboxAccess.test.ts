import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { publishWorkspaceEvent, subscribeWorkspace } from "../src/lib/events";
import { apiJson, getTestServer, login, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
const adminEmail = `access.admin.${run}@brightwavesolar.example`;
const memberEmail = `access.member.${run}@brightwavesolar.example`;
const password = "mailbox-access-pass-123";

let superAdmin: Session;
let admin: Session;
let member: Session;
let workspaceId: string;
let mailboxId: string;
let conversationId: string;
let messageId: string;
let attachmentId: string;
let outboxId: string;

async function signupAndJoin(label: string, role: "admin" | "member") {
  const email = role === "admin" ? adminEmail : memberEmail;
  const { url } = await getTestServer();
  const signup = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: `Access ${label}`, email, password }),
  });
  if (!signup.ok) throw new Error(`Signup failed: ${signup.status} ${await signup.text()}`);
  await markEmailVerified(email);
  const session = await login(email, password);
  const invite = await apiJson<{ invite: { token: string } }>(superAdmin, "/api/workspaces/invites", {
    method: "POST",
    json: { email, role },
  });
  await apiJson(session, "/api/workspaces/accept", { method: "POST", json: { token: invite.invite.token } });
  return session;
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  workspaceId = user.workspaceId!;
  await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxSendMode: "approval" } });
  admin = await signupAndJoin("Admin", "admin");
  member = await signupAndJoin("Member", "member");

  const created = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: "Access test",
      email: `access.${run}@brightwavesolar.example`,
      fromName: "Access Test",
      replyTo: "",
      username: `access.${run}@brightwavesolar.example`,
      password: "app-password-123",
      smtpHost: "smtp.brightwavesolar.example",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "imap.brightwavesolar.example",
      imapPort: 993,
      imapSecure: true,
      folder: "INBOX",
      enabled: true,
      isDefault: true,
      syncEnabled: false,
      ignoreAutoReplies: true,
    },
  });
  mailboxId = created.mailbox.id;

  const contact = await prismaUnscoped.contact.create({
    data: {
      workspaceId,
      firstName: "Access",
      lastName: "Buyer",
      email: `buyer.${run}@example.com`,
      city: "",
      state: "",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: superAdmin.userId,
    },
  });
  const conversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Restricted conversation",
      channel: "email",
      status: "open",
      contactId: contact.id,
      mailboxId,
      externalThreadId: `<access-${run}@example.com>`,
      lastMessageAt: new Date(),
    },
  });
  conversationId = conversation.id;
  const message = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId,
      direction: "inbound",
      kind: "email",
      body: "Please keep this private.",
      authorName: "Access Buyer",
      fromEmail: `buyer.${run}@example.com`,
      toEmail: `access.${run}@brightwavesolar.example`,
      externalId: `<access-message-${run}@example.com>`,
      status: "sent",
    },
  });
  messageId = message.id;
  const attachment = await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId,
      filename: "private.txt",
      contentType: "text/plain",
      size: 7,
      content: Buffer.from("private"),
    },
  });
  attachmentId = attachment.id;
  const outbox = await prismaUnscoped.emailOutbox.create({
    data: {
      workspaceId,
      mailboxId,
      toEmail: `buyer.${run}@example.com`,
      subject: "Restricted outbox",
      body: "Queued private reply",
      kind: "reply",
      status: "queued",
      createdById: superAdmin.userId,
    },
  });
  outboxId = outbox.id;
});

afterAll(async () => {
  await prismaUnscoped.mailbox.deleteMany({ where: { workspaceId } }).catch(() => undefined);
});

describe("mailbox access", () => {
  it("shows no mailbox data to an unassigned Admin", async () => {
    const list = await apiJson<{ conversations: { id: string }[] }>(admin, "/api/conversations");
    expect(list.conversations.some((item) => item.id === conversationId)).toBe(false);
    expect((await request(admin, `/api/conversations/${conversationId}`)).status).toBe(404);
    expect((await request(admin, `/api/mailboxes/attachments/${attachmentId}`)).status).toBe(404);
    const available = await apiJson<{ mailboxes: { id: string }[] }>(admin, "/api/mailboxes/available");
    expect(available.mailboxes).toEqual([]);
  });

  it("lets only the Super Admin list and grant access", async () => {
    const denied = await request(admin, `/api/mailboxes/${mailboxId}/access`);
    expect(denied.status).toBe(403);
    const access = await apiJson<{ users: { id: string; accessLevel: string | null }[] }>(
      superAdmin,
      `/api/mailboxes/${mailboxId}/access`,
    );
    expect(access.users.some((user) => user.id === admin.userId)).toBe(true);
    expect(access.users.some((user) => user.id === member.userId)).toBe(true);
    expect(access.users.every((user) => user.accessLevel === null)).toBe(true);
  });

  it("applies reply and view levels to conversations, replies and attachments", async () => {
    await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
      method: "PUT",
      json: {
        access: [
          { userId: admin.userId, accessLevel: "reply" },
          { userId: member.userId, accessLevel: "view" },
        ],
      },
    });

    const adminList = await apiJson<{ conversations: { id: string }[] }>(admin, "/api/conversations");
    expect(adminList.conversations.some((item) => item.id === conversationId)).toBe(true);
    expect((await request(admin, `/api/conversations/${conversationId}`)).status).toBe(200);

    const memberDetail = await request(member, `/api/conversations/${conversationId}`);
    expect(memberDetail.status).toBe(200);
    expect((await request(member, `/api/mailboxes/attachments/${attachmentId}`)).status).toBe(200);

    const memberEmail = await request(member, `/api/conversations/${conversationId}/messages`, {
      method: "POST",
      json: { kind: "email", body: "Trying to reply" },
    });
    expect(memberEmail.status).toBe(403);
    const memberComment = await request(member, `/api/conversations/${conversationId}/messages`, {
      method: "POST",
      json: { kind: "comment", body: "Internal note" },
    });
    expect(memberComment.status).toBe(201);
  });

  it("requires manage access to assign mailbox conversations", async () => {
    const denied = await request(member, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      json: { assigneeId: admin.userId },
    });
    expect(denied.status).toBe(403);

    await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
      method: "PUT",
      json: {
        access: [
          { userId: member.userId, accessLevel: "manage" },
          { userId: admin.userId, accessLevel: "view" },
        ],
      },
    });
    const allowed = await request(member, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      json: { assigneeId: admin.userId },
    });
    expect(allowed.status).toBe(200);
  });

  it("filters the outbox and requires reply access to send", async () => {
    const memberOutbox = await apiJson<{ emails: { id: string }[] }>(member, "/api/outbox");
    expect(memberOutbox.emails.some((email) => email.id === outboxId)).toBe(true);
    await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
      method: "PUT",
      json: { access: [{ userId: member.userId, accessLevel: "view" }] },
    });
    const viewOnlyOutbox = await apiJson<{ emails: { id: string }[] }>(member, "/api/outbox");
    expect(viewOnlyOutbox.emails.some((email) => email.id === outboxId)).toBe(false);
    const denied = await request(member, `/api/outbox/${outboxId}/send`, { method: "POST", json: {} });
    expect(denied.status).toBe(403);
    const deniedQueue = await request(member, "/api/outbox", {
      method: "POST",
      json: { toEmail: "customer@example.com", subject: "No access", body: "Should not queue" },
    });
    expect(deniedQueue.status).toBe(403);
  });

  it("revokes access and hides the mailbox again", async () => {
    await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
      method: "PUT",
      json: { access: [] },
    });
    expect((await request(admin, `/api/conversations/${conversationId}`)).status).toBe(404);
    const available = await apiJson<{ mailboxes: { id: string }[] }>(admin, "/api/mailboxes/available");
    expect(available.mailboxes).toEqual([]);
  });

  it("keeps shared-mailbox conversations visible under team scoping", async () => {
    const workspace = await prismaUnscoped.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { teamScoping: true },
    });
    const source = await prismaUnscoped.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    const legacy = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: "Legacy team conversation",
        channel: "email",
        status: "open",
        contactId: source.contactId,
        assigneeId: superAdmin.userId,
        externalThreadId: `<legacy-team-${run}@example.com>`,
        lastMessageAt: new Date(),
      },
    });

    await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
      method: "PUT",
      json: { access: [{ userId: member.userId, accessLevel: "view" }] },
    });
    await apiJson(superAdmin, "/api/settings/workspace", { method: "PATCH", json: { teamScoping: true } });
    try {
      const list = await apiJson<{ conversations: { id: string }[]; counts: { all: number } }>(
        member,
        "/api/conversations",
      );
      expect(list.conversations.some((item) => item.id === conversationId)).toBe(true);
      expect(list.conversations.some((item) => item.id === legacy.id)).toBe(false);
      expect((await request(member, `/api/conversations/${conversationId}`)).status).toBe(200);
      expect((await request(member, `/api/conversations/${legacy.id}`)).status).toBe(404);
    } finally {
      await prismaUnscoped.conversation.delete({ where: { id: legacy.id } }).catch(() => undefined);
      await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
        method: "PUT",
        json: { access: [] },
      }).catch(() => undefined);
      await apiJson(superAdmin, "/api/settings/workspace", {
        method: "PATCH",
        json: { teamScoping: workspace.teamScoping },
      }).catch(() => undefined);
    }
  });

  it("filters inbox SSE events and notifications by mailbox access", async () => {
    const memberEvents: { event: string; data: unknown }[] = [];
    const adminEvents: { event: string; data: unknown }[] = [];
    const unsubscribeMember = subscribeWorkspace(
      workspaceId,
      (event, data) => memberEvents.push({ event, data }),
      () => undefined,
      { userId: member.userId, role: "member" },
    );
    const unsubscribeAdmin = subscribeWorkspace(
      workspaceId,
      (event, data) => adminEvents.push({ event, data }),
      () => undefined,
      { userId: admin.userId, role: "admin" },
    );
    const notificationIds: string[] = [];

    try {
      await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
        method: "PUT",
        json: { access: [{ userId: member.userId, accessLevel: "view" }] },
      });
      await publishWorkspaceEvent(
        workspaceId,
        "inbox",
        { conversationId, mailboxId },
        { mailboxId },
      );
      expect(memberEvents).toEqual([
        { event: "inbox", data: { conversationId, mailboxId } },
      ]);
      expect(adminEvents).toEqual([]);

      await publishWorkspaceEvent(workspaceId, "notification", { id: "member-only" }, { userId: member.userId });
      expect(memberEvents).toContainEqual({ event: "notification", data: { id: "member-only" } });
      expect(adminEvents).toEqual([]);

      const visible = await prismaUnscoped.notification.create({
        data: {
          workspaceId,
          userId: member.userId,
          type: "conversation_assigned",
          title: "Mailbox notification",
          mailboxId,
        },
      });
      notificationIds.push(visible.id);
      const legacy = await prismaUnscoped.notification.create({
        data: {
          workspaceId,
          userId: member.userId,
          type: "conversation_assigned",
          title: "Legacy notification",
        },
      });
      notificationIds.push(legacy.id);

      const first = await apiJson<{ notifications: { id: string }[] }>(member, "/api/notifications");
      expect(first.notifications.some((row) => row.id === visible.id)).toBe(true);
      expect(first.notifications.some((row) => row.id === legacy.id)).toBe(true);

      await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
        method: "PUT",
        json: { access: [] },
      });
      await publishWorkspaceEvent(
        workspaceId,
        "inbox",
        { conversationId, mailboxId },
        { mailboxId },
      );
      expect(memberEvents.filter((item) => item.event === "inbox")).toHaveLength(1);

      const second = await apiJson<{ notifications: { id: string }[] }>(member, "/api/notifications");
      expect(second.notifications.some((row) => row.id === visible.id)).toBe(false);
      expect(second.notifications.some((row) => row.id === legacy.id)).toBe(true);
      const denied = await request(member, "/api/notifications/read", {
        method: "POST",
        json: { id: visible.id },
      });
      expect(denied.status).toBe(404);
    } finally {
      unsubscribeMember();
      unsubscribeAdmin();
      await prismaUnscoped.notification.deleteMany({ where: { id: { in: notificationIds } } }).catch(() => undefined);
      await apiJson(superAdmin, `/api/mailboxes/${mailboxId}/access`, {
        method: "PUT",
        json: { access: [] },
      }).catch(() => undefined);
    }
  });
});
