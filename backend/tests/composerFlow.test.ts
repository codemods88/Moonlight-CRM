import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

const run = Date.now().toString(36);
let superAdmin: Session;
let workspaceId: string;

async function createMailbox(label: string) {
  const local = `composer-${label}-${run}`;
  const result = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: `Composer ${label}`,
      email: `${local}@brightwavesolar.example`,
      fromName: "Composer Test",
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

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login("dana.whitfield@brightwavesolar.example");
  const me = await apiJson<{ user: { workspace: { id: string } } }>(superAdmin, "/api/me");
  workspaceId = me.user.workspace.id;
});

describe("composer flow", () => {
  it("links a forward draft to its thread without creating a second draft id", async () => {
    const mailboxId = await createMailbox("forward");
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const conversation = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: "Composer thread",
        channel: "email",
        contactId: contact.id,
        mailboxId,
        lastMessageAt: new Date(),
      },
    });

    const draft = await apiJson<{
      email: { id: string; conversationId: string | null; ccEmails: string | null };
    }>(superAdmin, "/api/outbox", {
      method: "POST",
      json: {
        mailboxId,
        conversationId: conversation.id,
        toEmail: "forward@example.com",
        subject: "Fwd: Composer thread",
        body: "---------- Forwarded message ----------\nBody",
        status: "draft",
      },
    });
    expect(draft.email.conversationId).toBe(conversation.id);

    const updated = await apiJson<{
      email: { id: string; conversationId: string | null; ccEmails: string | null; bccEmails: string | null };
    }>(superAdmin, `/api/outbox/${draft.email.id}`, {
      method: "PATCH",
      json: {
        body: "Updated forward body",
        ccEmails: "cc@example.com",
        bccEmails: "bcc@example.com",
      },
    });
    expect(updated.email.id).toBe(draft.email.id);
    expect(updated.email.conversationId).toBe(conversation.id);
    expect(JSON.parse(updated.email.ccEmails ?? "[]")).toEqual(["cc@example.com"]);
    expect(JSON.parse(updated.email.bccEmails ?? "[]")).toEqual(["bcc@example.com"]);

    const rows = await prismaUnscoped.emailOutbox.count({
      where: { workspaceId, subject: "Fwd: Composer thread" },
    });
    expect(rows).toBe(1);
  });

  it("rejects a spoofed sender on a draft update", async () => {
    const mailboxId = await createMailbox("sender");
    const draft = await apiJson<{ email: { id: string } }>(superAdmin, "/api/outbox", {
      method: "POST",
      json: {
        mailboxId,
        toEmail: "recipient@example.com",
        subject: "Sender validation",
        body: "Draft body",
        status: "draft",
      },
    });
    const spoofed = await request(superAdmin, `/api/outbox/${draft.email.id}`, {
      method: "PATCH",
      json: { fromEmail: "attacker@example.com" },
    });
    expect(spoofed.status).toBe(400);
  });

  it("refuses to attach a draft to a thread in another mailbox", async () => {
    const mailboxId = await createMailbox("owner");
    const otherMailboxId = await createMailbox("other");
    const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
    const conversation = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: "Mailbox-bound thread",
        channel: "email",
        contactId: contact.id,
        mailboxId,
        lastMessageAt: new Date(),
      },
    });

    const response = await request(superAdmin, "/api/outbox", {
      method: "POST",
      json: {
        mailboxId: otherMailboxId,
        conversationId: conversation.id,
        toEmail: "forward@example.com",
        subject: "Fwd: Mailbox-bound thread",
        body: "Nope",
        status: "draft",
      },
    });
    expect(response.status).toBe(404);
  });
});
