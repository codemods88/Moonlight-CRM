import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import PostalMime, { type Address, type Attachment, type Email } from "postal-mime";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { publishWorkspaceEvent } from "../lib/events";
import { decryptMailboxPassword } from "../lib/mailboxCrypto";
import { assertSafeMailHost } from "../lib/mailboxValidation";
import { createActivity } from "./activity";

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 12;
const INITIAL_SYNC_MESSAGES = 50;
const SYNC_LOCK_MS = 15 * 60_000;
const SENDING_TIMEOUT_MS = 10 * 60_000;

type MailboxRecord = {
  id: string;
  workspaceId: string;
  email: string;
  createdById: string | null;
  folder: string;
  ignoreAutoReplies: boolean;
  lastUid: number;
  uidValidity: string | null;
};

export type SyncResult = { imported: number; skipped: number; errors: number };

function addressOf(address: Address | undefined): { email: string; name: string } | null {
  if (!address) return null;
  if ("address" in address && address.address) {
    return { email: address.address.toLowerCase(), name: address.name || address.address };
  }
  if ("group" in address) {
    const first = address.group?.[0];
    if (first) return { email: first.address.toLowerCase(), name: first.name || first.address };
  }
  return null;
}

function normalizedMessageId(value: string | undefined, mailboxEmail: string): string {
  const id = value?.trim();
  if (id) return id.startsWith("<") ? id : `<${id}>`;
  const domain = mailboxEmail.split("@")[1] || "moonlight.local";
  return `<${crypto.randomUUID()}@${domain}>`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function headerValue(email: Email, name: string): string {
  return email.headers.find((header) => header.key.toLowerCase() === name)?.value ?? "";
}

function attachmentBytes(attachment: Attachment): Buffer | null {
  if (typeof attachment.content === "string") {
    return Buffer.from(attachment.content, attachment.encoding === "base64" ? "base64" : "utf8");
  }
  if (attachment.content instanceof ArrayBuffer) return Buffer.from(new Uint8Array(attachment.content));
  return Buffer.from(attachment.content);
}

function contactName(fromName: string, email: string): { firstName: string; lastName: string } {
  const cleaned = fromName.replace(/[<>"]/g, "").trim();
  if (cleaned && cleaned.toLowerCase() !== email.toLowerCase()) {
    const [firstName, ...rest] = cleaned.split(/\s+/);
    return { firstName: firstName.slice(0, 80), lastName: rest.join(" ").slice(0, 80) };
  }
  const local = email.split("@")[0]?.replace(/[._-]+/g, " ").trim() || "Unknown";
  const [firstName, ...rest] = local.split(/\s+/);
  return { firstName: (firstName || "Unknown").slice(0, 80), lastName: rest.join(" ").slice(0, 80) };
}

async function findOrCreateContact(mailbox: MailboxRecord, fromEmail: string, fromName: string) {
  const existing = await prisma.contact.findFirst({ where: { email: fromEmail } });
  if (existing) return existing;
  let ownerId = mailbox.createdById;
  if (!ownerId) {
    const owner = await prisma.user.findFirst({
      where: { role: { in: ["super_admin", "admin"] }, disabledAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    ownerId = owner?.id ?? null;
  }
  if (!ownerId) throw new Error("No active administrator is available to own an inbound contact.");
  const name = contactName(fromName, fromEmail);
  return prisma.contact.create({
    data: {
      firstName: name.firstName,
      lastName: name.lastName,
      email: fromEmail,
      city: "",
      state: "",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId,
      userModified: false,
    },
  });
}

async function findConversationForMessage(
  mailbox: MailboxRecord,
  messageId: string,
  inReplyTo: string,
  references: string,
) {
  const candidates = [inReplyTo, ...references.split(/\s+/)]
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 20);
  if (candidates.length) {
    const parent = await prisma.message.findFirst({
      where: { externalId: { in: candidates }, conversation: { mailboxId: mailbox.id } },
      orderBy: { createdAt: "desc" },
      select: { conversationId: true },
    });
    if (parent) {
      return prisma.conversation.findUnique({ where: { id: parent.conversationId } });
    }
  }
  return prisma.conversation.findFirst({
    where: { mailboxId: mailbox.id, externalThreadId: messageId },
  });
}

async function importMessage(
  mailbox: MailboxRecord,
  parsed: Email,
  receivedAt: Date,
): Promise<"imported" | "skipped"> {
  const from = addressOf(parsed.from);
  if (!from) return "skipped";
  if (from.email === mailbox.email.toLowerCase()) return "skipped";
  const autoSubmitted = headerValue(parsed, "auto-submitted").toLowerCase();
  if (
    mailbox.ignoreAutoReplies &&
    autoSubmitted &&
    autoSubmitted !== "no" &&
    /auto-(replied|generated)/.test(autoSubmitted)
  ) {
    return "skipped";
  }

  const messageId = normalizedMessageId(parsed.messageId, mailbox.email);
  const duplicate = await prisma.message.findFirst({
    where: { externalId: messageId },
    select: { id: true },
  });
  if (duplicate) return "skipped";

  const contact = await findOrCreateContact(mailbox, from.email, from.name);
  const inReplyTo = parsed.inReplyTo?.trim() ?? "";
  const references = parsed.references?.trim() ?? "";
  const subject = (parsed.subject ?? "(No subject)").slice(0, 300);
  const text = (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "")).trim() || "(No message body)";
  const htmlBody = parsed.html ? parsed.html.slice(0, 2_000_000) : null;
  const date = parsed.date && !Number.isNaN(new Date(parsed.date).getTime()) ? new Date(parsed.date) : receivedAt;

  let conversation = await findConversationForMessage(mailbox, messageId, inReplyTo, references);
  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        subject,
        channel: "email",
        status: "open",
        contactId: contact.id,
        mailboxId: mailbox.id,
        externalThreadId: messageId,
        unread: true,
        lastMessageAt: date,
      },
    });
  } else if (!conversation.mailboxId) {
    conversation = await prisma.conversation.update({
      where: { id: conversation.id },
      data: { mailboxId: mailbox.id, externalThreadId: conversation.externalThreadId ?? messageId },
    });
  }

  let message;
  try {
    message = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: "inbound",
        kind: "email",
        body: text,
        authorName: from.name || from.email,
        subject,
        fromEmail: from.email,
        toEmail: mailbox.email,
        htmlBody,
        externalId: messageId,
        status: "sent",
        createdAt: date,
      },
    });
  } catch (error) {
    if (/Unique constraint/i.test(error instanceof Error ? error.message : "")) return "skipped";
    throw error;
  }

  const attachmentLimit = Math.min(parsed.attachments.length, MAX_ATTACHMENTS);
  let attachmentBytesTotal = 0;
  for (const attachment of parsed.attachments.slice(0, attachmentLimit)) {
    const content = attachmentBytes(attachment);
    if (
      !content ||
      content.length > MAX_ATTACHMENT_BYTES ||
      attachmentBytesTotal + content.length > MAX_TOTAL_ATTACHMENT_BYTES
    ) {
      continue;
    }
    attachmentBytesTotal += content.length;
    await prisma.mailboxAttachment.create({
      data: {
        workspaceId: mailbox.workspaceId,
        messageId: message.id,
        filename: (attachment.filename || "attachment").slice(0, 200),
        contentType: (attachment.mimeType || "application/octet-stream").slice(0, 120),
        size: content.length,
        content,
      },
    });
  }

  await createActivity({
    type: "email",
    title: `Email from ${from.name || from.email}`,
    body: text,
    subject,
    direction: "inbound",
    occurredAt: date,
    ownerId: contact.ownerId,
    meta: {
      conversationId: conversation.id,
      mailboxId: mailbox.id,
      messageId,
      delivery: "inbound",
    },
    associations: [
      { recordType: "contact", recordId: contact.id },
      ...(contact.companyId ? [{ recordType: "company" as const, recordId: contact.companyId }] : []),
    ],
  });

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: date,
      unread: true,
      status: "open",
      userModified: false,
    },
  });
  await publishWorkspaceEvent(
    mailbox.workspaceId,
    "inbox",
    { conversationId: conversation.id, mailboxId: mailbox.id },
    { mailboxId: mailbox.id },
  );
  return "imported";
}

/** Fetches new messages for one mailbox. Returns without work when another sync holds the lock. */
export async function syncMailbox(mailboxId: string): Promise<SyncResult & { locked?: boolean }> {
  const mailbox = await prisma.mailbox.findUnique({ where: { id: mailboxId } });
  if (!mailbox || !mailbox.enabled || !mailbox.syncEnabled) return { imported: 0, skipped: 0, errors: 0 };
  const locked = await prisma.mailbox.updateMany({
    where: {
      id: mailbox.id,
      OR: [{ syncLockedAt: null }, { syncLockedAt: { lt: new Date(Date.now() - SYNC_LOCK_MS) } }],
    },
    data: { syncLockedAt: new Date() },
  });
  if (!locked.count) return { imported: 0, skipped: 0, errors: 0, locked: true };

  let client: ImapFlow | null = null;
  const result: SyncResult = { imported: 0, skipped: 0, errors: 0 };
  let lastError: string | null = null;
  try {
    await assertSafeMailHost(mailbox.imapHost);
    client = new ImapFlow({
      host: mailbox.imapHost,
      port: mailbox.imapPort,
      secure: mailbox.imapSecure,
      auth: { user: mailbox.username, pass: decryptMailboxPassword(mailbox.passwordCiphertext) },
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 60_000,
      logger: false,
    });
    await client.connect();
    const folder = mailbox.folder || "INBOX";
    const lock = await client.getMailboxLock(folder);
    try {
      const status = await client.status(folder, { uidValidity: true, uidNext: true });
      if (!status) throw new Error("Could not read the mailbox status.");
      const validity = String(status.uidValidity ?? "");
      const uidNext = status.uidNext ?? 0;
      let fromUid = mailbox.lastUid;
      if (!mailbox.uidValidity || validity !== mailbox.uidValidity || fromUid >= uidNext) {
        fromUid = Math.max(0, uidNext - 1 - INITIAL_SYNC_MESSAGES);
      }
      let maxUid = fromUid;
      if (uidNext > fromUid + 1) {
        const fetched: { uid: number; source: Buffer }[] = [];
        for await (const item of client.fetch(`${fromUid + 1}:*`, { uid: true, source: true })) {
          if (item.uid && item.source) fetched.push({ uid: item.uid, source: item.source });
        }
        fetched.sort((a, b) => a.uid - b.uid);
        for (const item of fetched) {
          maxUid = Math.max(maxUid, item.uid);
          try {
            const parsed = await PostalMime.parse(item.source);
            const outcome = await importMessage(
              { ...mailbox, lastUid: fromUid, uidValidity: mailbox.uidValidity },
              parsed,
              new Date(),
            );
            if (outcome === "imported") result.imported += 1;
            else result.skipped += 1;
          } catch (error) {
            result.errors += 1;
            lastError = error instanceof Error ? error.message.slice(0, 500) : "Could not import a message.";
            console.error("[mailbox-sync]", mailboxId, lastError);
          }
        }
      }
      await prisma.mailbox.update({
        where: { id: mailbox.id },
        data: {
          lastUid: maxUid,
          uidValidity: validity,
          lastSyncAt: new Date(),
          lastSyncError: lastError,
          syncLockedAt: null,
        },
      });
    } finally {
      lock.release();
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message.slice(0, 500) : "Mailbox sync failed.";
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { lastSyncError: lastError, syncLockedAt: null },
    });
    throw error;
  } finally {
    await client?.logout().catch(() => undefined);
  }
  return result;
}

let running = false;

/** Polls every enabled mailbox on a coarse interval; disabled with MAILBOX_SYNC=off. */
export function startMailboxScheduler() {
  if (process.env.MAILBOX_SYNC === "off") return () => undefined;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await prismaUnscoped.emailOutbox.updateMany({
        where: { status: "sending", lastAttemptAt: { lt: new Date(Date.now() - SENDING_TIMEOUT_MS) } },
        data: { status: "failed", error: "Delivery timed out. Retry from the Email outbox." },
      });
      const mailboxes = await prismaUnscoped.mailbox.findMany({
        where: { enabled: true, syncEnabled: true },
        select: { id: true, workspaceId: true },
      });
      for (const mailbox of mailboxes) {
        await runWithWorkspace(mailbox.workspaceId, () => syncMailbox(mailbox.id)).catch((error) => {
          console.error("[mailbox-scheduler]", mailbox.id, error instanceof Error ? error.message : error);
        });
      }
    } finally {
      running = false;
    }
  };
  const interval = Math.max(60_000, Number(process.env.MAILBOX_SYNC_INTERVAL_MS ?? 900_000) || 900_000);
  const timer = setInterval(() => void tick(), interval);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
