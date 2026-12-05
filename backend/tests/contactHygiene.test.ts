import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { findConversationForMessage, normalizeThreadSubject } from "../src/services/mailboxSync";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
let superAdmin: Session;
let workspaceId: string;
let ownerId: string;
let mailboxId: string;

function mailboxPayload() {
  const local = `hygiene-mailbox-${run}`;
  return {
    name: "Hygiene inbox",
    email: `${local}@brightwavesolar.example`,
    fromName: "Hygiene Support",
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
  };
}

async function createContact(label: string, email = `hygiene-${run}-${label}@example.com`) {
  return prismaUnscoped.contact.create({
    data: {
      workspaceId,
      firstName: label,
      lastName: "Contact",
      email,
      city: "",
      state: "CA",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId,
    },
  });
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({
    where: { id: superAdmin.userId },
    select: { workspaceId: true },
  });
  workspaceId = user.workspaceId as string;
  ownerId = superAdmin.userId;
  const created = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: mailboxPayload(),
  });
  mailboxId = created.mailbox.id;
});


describe("contact duplicates and merge", () => {
  it("groups active contacts by normalized email and merges their history", async () => {
    const email = `hygiene-${run}-dupe@example.com`;
    const source = await createContact("Source", email);
    const target = await createContact("Target", email.toUpperCase());
    const conversation = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: `Hygiene conversation ${run}`,
        channel: "email",
        contactId: source.id,
        mailboxId,
        lastMessageAt: new Date(),
      },
    });
    const task = await prismaUnscoped.task.create({
      data: {
        workspaceId,
        title: `Hygiene task ${run}`,
        dueDate: new Date(),
        type: "To-do",
        priority: "Medium",
        contactId: source.id,
        assigneeId: ownerId,
      },
    });
    const outbox = await prismaUnscoped.emailOutbox.create({
      data: {
        workspaceId,
        mailboxId,
        contactId: source.id,
        toEmail: email,
        subject: `Hygiene outbox ${run}`,
        body: "Hello",
        kind: "manual",
      },
    });

    const duplicates = await apiJson<{
      groups: { email: string; contacts: { id: string }[] }[];
      total: number;
    }>(superAdmin, "/api/contacts/duplicates");
    const group = duplicates.groups.find((entry) => entry.email === email);
    expect(group?.contacts.map((contact) => contact.id).sort()).toEqual([source.id, target.id].sort());

    const self = await request(superAdmin, `/api/contacts/${source.id}/merge`, {
      method: "POST",
      json: { targetId: source.id },
    });
    expect(self.status).toBe(400);

    const merged = await apiJson<{ merged: { conversations: number; tasks: number; outbox: number } }>(
      superAdmin,
      `/api/contacts/${source.id}/merge`,
      { method: "POST", json: { targetId: target.id } },
    );
    expect(merged.merged.conversations).toBe(1);
    expect(merged.merged.tasks).toBe(1);
    expect(merged.merged.outbox).toBe(1);

    const [movedConversation, movedTask, movedOutbox, sourceAfter] = await Promise.all([
      prismaUnscoped.conversation.findUniqueOrThrow({ where: { id: conversation.id } }),
      prismaUnscoped.task.findUniqueOrThrow({ where: { id: task.id } }),
      prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: outbox.id } }),
      prismaUnscoped.contact.findUniqueOrThrow({ where: { id: source.id } }),
    ]);
    expect(movedConversation.contactId).toBe(target.id);
    expect(movedTask.contactId).toBe(target.id);
    expect(movedOutbox.contactId).toBe(target.id);
    expect(sourceAfter.deletedAt).not.toBeNull();

    const after = await apiJson<{ groups: { email: string }[] }>(superAdmin, "/api/contacts/duplicates");
    expect(after.groups.some((entry) => entry.email === email)).toBe(false);
  });

  it("refuses to merge a contact from another workspace", async () => {
    const source = await createContact("Cross");
    const otherWorkspace = await prismaUnscoped.workspace.create({
      data: { name: `Hygiene other ${run}`, slug: `hygiene-other-${run}` },
    });
    const foreign = await prismaUnscoped.contact.create({
      data: {
        workspaceId: otherWorkspace.id,
        firstName: "Foreign",
        lastName: "Contact",
        email: `hygiene-${run}-foreign@example.com`,
        city: "",
        state: "CA",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId,
      },
    });
    try {
      const response = await request(superAdmin, `/api/contacts/${source.id}/merge`, {
        method: "POST",
        json: { targetId: foreign.id },
      });
      expect(response.status).toBe(404);
    } finally {
      await prismaUnscoped.contact.delete({ where: { id: foreign.id } });
      await prismaUnscoped.workspace.delete({ where: { id: otherWorkspace.id } });
    }
  });
});

describe("subject fallback threading", () => {
  it("normalizes reply and forward prefixes", () => {
    expect(normalizeThreadSubject("Re: FWD: Solar quote")).toBe("solar quote");
    expect(normalizeThreadSubject("  AW:  Panel   install ")).toBe("panel install");
  });

  it("matches a broken-header reply only within the same mailbox, contact and 30 days", async () => {
    const contact = await createContact("Thread");
    const other = await createContact("OtherThread");
    const conversation = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: "Solar quote",
        channel: "email",
        contactId: contact.id,
        mailboxId,
        lastMessageAt: new Date(),
      },
    });
    await prismaUnscoped.message.create({
      data: {
        workspaceId,
        conversationId: conversation.id,
        direction: "inbound",
        body: "Original",
        authorName: contact.firstName,
        externalId: `<thread-${run}@example.com>`,
      },
    });
    const mailboxRecord = { id: mailboxId } as unknown as Parameters<typeof findConversationForMessage>[0];

    const matched = await findConversationForMessage(
      mailboxRecord,
      `<reply-${run}@example.com>`,
      "",
      "",
      { contactId: contact.id, subject: "RE: Solar quote", date: new Date() },
    );
    expect(matched?.id).toBe(conversation.id);

    const otherContact = await findConversationForMessage(
      mailboxRecord,
      `<other-${run}@example.com>`,
      "",
      "",
      { contactId: other.id, subject: "Re: Solar quote", date: new Date() },
    );
    expect(otherContact).toBeNull();

    const tooOld = await findConversationForMessage(
      mailboxRecord,
      `<old-${run}@example.com>`,
      "",
      "",
      {
        contactId: contact.id,
        subject: "Re: Solar quote",
        date: new Date(Date.now() + 31 * 86_400_000),
      },
    );
    expect(tooOld).toBeNull();

    const byHeader = await findConversationForMessage(
      mailboxRecord,
      `<header-${run}@example.com>`,
      `<thread-${run}@example.com>`,
      "",
      { contactId: other.id, subject: "Unrelated", date: new Date() },
    );
    expect(byHeader?.id).toBe(conversation.id);
  });
});
