import crypto from "node:crypto";
import type { ImapFlow } from "imapflow";
import PostalMime, { type Address, type Attachment, type Email } from "postal-mime";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { publishWorkspaceEvent } from "../lib/events";
import { imapClient, type MailboxConnection } from "../lib/mailClient";
import { assertSafeMailHost } from "../lib/mailboxValidation";
import { addSuppression } from "./mailboxPolicy";
import { scanAttachment, storeAttachmentBytes } from "./attachmentStore";
import { routeInboundConversation } from "./mailboxRouting";
import { createActivity } from "./activity";
import { acquireLease, releaseLease, renewLease } from "../lib/lease";

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 12;
const INITIAL_SYNC_MESSAGES = 50;
const SYNC_LOCK_MS = 15 * 60_000;
const SENDING_TIMEOUT_MS = 10 * 60_000;

type MailboxRecord = MailboxConnection & {
  name: string;
  createdById: string | null;
  enabled: boolean;
  syncEnabled: boolean;
  ignoreAutoReplies: boolean;
  lastUid: number;
  uidValidity: string | null;
  syncSent: boolean;
  syncDrafts: boolean;
  syncReadState: boolean;
  sentFolder: string;
  draftsFolder: string;
  routingStrategy: string;
  routingTeamId: string | null;
  roundRobinCursor: number;
  slaFirstResponseMinutes: number | null;
  slaNextResponseMinutes: number | null;
};

export type SyncResult = { imported: number; skipped: number; errors: number; bounces?: number };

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

function addressListJson(addresses: Address[] | undefined): string | null {
  const emails = [...new Set((addresses ?? []).map((address) => addressOf(address)?.email).filter(Boolean))];
  return emails.length ? JSON.stringify(emails) : null;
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

async function storeAttachments(
  mailbox: MailboxRecord,
  messageId: string,
  attachments: Attachment[],
): Promise<void> {
  const limit = Math.min(attachments.length, MAX_ATTACHMENTS);
  let total = 0;
  for (const attachment of attachments.slice(0, limit)) {
    const bytes = attachmentBytes(attachment);
    if (!bytes || bytes.length > MAX_ATTACHMENT_BYTES || total + bytes.length > MAX_TOTAL_ATTACHMENT_BYTES) {
      continue;
    }
    total += bytes.length;
    const filename = (attachment.filename || "attachment").slice(0, 200);
    const contentType = (attachment.mimeType || "application/octet-stream").slice(0, 120);
    const scan = await scanAttachment(filename, contentType, bytes);
    const stored = await storeAttachmentBytes(bytes);
    await prisma.mailboxAttachment.create({
      data: {
        workspaceId: mailbox.workspaceId as string,
        messageId,
        filename,
        contentType,
        size: bytes.length,
        content: stored.content,
        storageKey: stored.storageKey,
        sha256: stored.sha256,
        scanStatus: scan.status,
        scanDetail: scan.detail,
        quarantinedAt: scan.status === "quarantined" ? new Date() : null,
      },
    });
  }
}

async function importMessage(
  mailbox: MailboxRecord,
  parsed: Email,
  receivedAt: Date,
  meta: { uid: number; folder: string; seen: boolean },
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
    // The same message can legitimately arrive in two mailboxes (for example a
    // shared alias), so a duplicate is only a duplicate inside this mailbox.
    where: { externalId: messageId, conversation: { mailboxId: mailbox.id } },
    select: { id: true },
  });
  if (duplicate) {
    if (meta.seen) {
      await prisma.message.update({ where: { id: duplicate.id }, data: { seenAt: new Date() } });
      const conversation = await prisma.message.findUnique({
        where: { id: duplicate.id },
        select: { conversationId: true },
      });
      if (conversation) {
        const unseen = await prisma.message.count({
          where: { conversationId: conversation.conversationId, direction: "inbound", seenAt: null },
        });
        await prisma.conversation.update({
          where: { id: conversation.conversationId },
          data: { unread: unseen > 0 },
        });
      }
    }
    return "skipped";
  }

  const contact = await findOrCreateContact(mailbox, from.email, from.name);
  const inReplyTo = parsed.inReplyTo?.trim() ?? "";
  const references = parsed.references?.trim() ?? "";
  const subject = (parsed.subject ?? "(No subject)").slice(0, 300);
  const text = (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "")).trim() || "(No message body)";
  const htmlBody = parsed.html ? parsed.html.slice(0, 2_000_000) : null;
  const date = parsed.date && !Number.isNaN(new Date(parsed.date).getTime()) ? new Date(parsed.date) : receivedAt;

  let conversation = await findConversationForMessage(mailbox, messageId, inReplyTo, references);
  let createdNow = false;
  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        subject,
        channel: "email",
        status: "open",
        contactId: contact.id,
        mailboxId: mailbox.id,
        externalThreadId: messageId,
        unread: !meta.seen,
        lastMessageAt: date,
        lastInboundAt: date,
      },
    });
    createdNow = true;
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
        ccEmails: addressListJson(parsed.cc),
        bccEmails: addressListJson(parsed.bcc),
        htmlBody,
        externalId: messageId,
        status: "sent",
        seenAt: meta.seen ? new Date() : null,
        imapUid: meta.uid,
        imapFolder: meta.folder,
        createdAt: date,
      },
    });
  } catch (error) {
    if (/Unique constraint/i.test(error instanceof Error ? error.message : "")) return "skipped";
    throw error;
  }

  await storeAttachments(mailbox, message.id, parsed.attachments);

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

  // Read state is per message: a seen message must not mark an older unread
  // one as read in the shared inbox.
  const unseen = await prisma.message.count({
    where: { conversationId: conversation.id, direction: "inbound", seenAt: null },
  });
  // A customer follow-up restarts the next-response target and clears the
  // previous breach so a fresh one can be raised against the new message.
  const isNewerInbound =
    !conversation.lastInboundAt || date.getTime() >= conversation.lastInboundAt.getTime();
  const followUpDue =
    isNewerInbound && conversation.firstResponseAt && mailbox.slaNextResponseMinutes
      ? new Date(date.getTime() + mailbox.slaNextResponseMinutes * 60_000)
      : null;
  await prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: date,
      lastInboundAt: date,
      unread: unseen > 0,
      status: "open",
      userModified: false,
      ...(followUpDue
        ? { slaDueAt: followUpDue, slaBreachedAt: null, slaNotifiedAt: null }
        : {}),
    },
  });

  if (createdNow) {
    await routeInboundConversation(conversation.id, mailbox).catch((error) => {
      console.error("[mailbox-routing]", mailbox.id, error instanceof Error ? error.message : error);
    });
  }

  await publishWorkspaceEvent(
    mailbox.workspaceId as string,
    "inbox",
    { conversationId: conversation.id, mailboxId: mailbox.id },
    { mailboxId: mailbox.id },
  );
  return "imported";
}

/**
 * A delivery status notification is not a customer email. It is turned into a
 * suppression, an outbox failure and a system message on the original thread.
 */
async function handleBounce(mailbox: MailboxRecord, parsed: Email): Promise<boolean> {
  const contentType = headerValue(parsed, "content-type").toLowerCase();
  const from = addressOf(parsed.from)?.email ?? "";
  const looksLikeReport =
    contentType.includes("multipart/report") ||
    contentType.includes("delivery-status") ||
    /mailer-daemon|postmaster/.test(from);
  if (!looksLikeReport) return false;

  const report = parsed.attachments
    .filter((attachment) => /delivery-status|message\/rfc822|text\/plain/i.test(attachment.mimeType ?? ""))
    .map((attachment) => attachmentBytes(attachment)?.toString("utf8") ?? "")
    .join("\n");
  const source = `${report}\n${parsed.text ?? ""}`;
  const recipient = source.match(/Final-Recipient:\s*rfc822;\s*<?([^\s>]+)>?/i)?.[1]?.toLowerCase();
  const status = source.match(/Status:\s*([245]\.\d+\.\d+)/i)?.[1];
  const action = source.match(/Action:\s*(\w+)/i)?.[1] ?? "";
  const originalId = source.match(/Original-Message-ID:\s*(<[^>]+>)/i)?.[1];
  const diagnostic = source.match(/Diagnostic-Code:\s*([^\n\r]+)/i)?.[1]?.slice(0, 300) ?? null;
  if (!recipient || !/fail/i.test(action)) return false;

  const permanent = Boolean(status?.startsWith("5"));
  if (permanent) {
    await addSuppression({
      workspaceId: mailbox.workspaceId as string,
      email: recipient,
      reason: "bounce",
      detail: diagnostic ?? status ?? "Permanent delivery failure",
      source: "imap-bounce",
    });
  }

  let conversationId: string | null = null;
  if (originalId) {
    const outbox = await prisma.emailOutbox.findFirst({
      where: { OR: [{ rfcMessageId: originalId }, { rfcMessageId: originalId.replace(/^<|>$/g, "") }] },
      select: { id: true, conversationId: true },
    });
    if (outbox) {
      conversationId = outbox.conversationId;
      await prisma.emailOutbox.update({
        where: { id: outbox.id },
        data: {
          status: "failed",
          failureType: permanent ? "permanent" : "retryable",
          nextAttemptAt: permanent ? null : new Date(Date.now() + 30 * 60_000),
          error: `Delivery ${permanent ? "failed permanently" : "was delayed"}: ${diagnostic ?? status ?? "bounce"}`,
          blockedReason: permanent ? "Address bounced; suppressed." : null,
        },
      });
    }
  }

  if (conversationId) {
    await prisma.message.create({
      data: {
        conversationId,
        direction: "inbound",
        kind: "system",
        body: `Delivery ${permanent ? "failed" : "delayed"} for ${recipient}. ${diagnostic ?? status ?? ""}`.trim(),
        authorName: "Mail delivery",
        toEmail: recipient,
        fromEmail: from,
        status: "delivered",
        seenAt: new Date(),
      },
    }).catch(() => undefined);
    await publishWorkspaceEvent(
      mailbox.workspaceId as string,
      "inbox",
      { conversationId, mailboxId: mailbox.id },
      { mailboxId: mailbox.id },
    );
  }
  return true;
}

/** Imports mail sent from another client so the shared inbox stays truthful. */
async function importSentMessage(
  mailbox: MailboxRecord,
  parsed: Email,
  meta: { uid: number; folder: string },
): Promise<"imported" | "skipped"> {
  const messageId = normalizedMessageId(parsed.messageId, mailbox.email);
  const existing = await prisma.message.findFirst({
    where: { externalId: messageId, conversation: { mailboxId: mailbox.id } },
    select: { id: true },
  });
  if (existing) return "skipped";

  // A message this CRM already recorded in the outbox is reconciled, not duplicated.
  const outbox = await prisma.emailOutbox.findFirst({
    where: {
      OR: [{ rfcMessageId: messageId }, { rfcMessageId: messageId.replace(/^<|>$/g, "") }],
    },
    select: { id: true },
  });
  if (outbox) {
    await prisma.emailOutbox.update({
      where: { id: outbox.id },
      data: { status: "sent", sentAt: new Date(), error: null, failureType: null, nextAttemptAt: null },
    });
    return "skipped";
  }

  const recipients = (parsed.to ?? [])
    .map((address) => addressOf(address)?.email)
    .filter((value): value is string => Boolean(value));
  const contact = recipients.length
    ? await prisma.contact.findFirst({ where: { email: { in: recipients } }, select: { id: true } })
    : null;
  if (!contact) return "skipped";

  const subject = (parsed.subject ?? "(No subject)").slice(0, 300);
  const text = (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "")).trim() || "(No message body)";
  const references = parsed.references?.trim() ?? "";
  const inReplyTo = parsed.inReplyTo?.trim() ?? "";
  let conversation = await findConversationForMessage(mailbox, messageId, inReplyTo, references);
  if (!conversation) {
    conversation = await prisma.conversation.findFirst({
      where: { mailboxId: mailbox.id, contactId: contact.id },
      orderBy: { lastMessageAt: "desc" },
    });
  }
  if (!conversation) {
    conversation = await prisma.conversation.create({
      data: {
        subject,
        channel: "email",
        status: "open",
        contactId: contact.id,
        mailboxId: mailbox.id,
        externalThreadId: messageId,
        unread: false,
        lastMessageAt: parsed.date ? new Date(parsed.date) : new Date(),
      },
    });
  }
  const date = parsed.date && !Number.isNaN(new Date(parsed.date).getTime()) ? new Date(parsed.date) : new Date();
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: "outbound",
      kind: "email",
      body: text,
      htmlBody: parsed.html ? parsed.html.slice(0, 2_000_000) : null,
      authorName: mailbox.fromName,
      subject,
      fromEmail: mailbox.email,
      toEmail: recipients[0] ?? null,
      ccEmails: addressListJson(parsed.cc),
      bccEmails: addressListJson(parsed.bcc),
      externalId: messageId,
      status: "sent",
      seenAt: new Date(),
      imapUid: meta.uid,
      imapFolder: meta.folder,
      createdAt: date,
    },
  }).catch((error) => {
    if (!/Unique constraint/i.test(error instanceof Error ? error.message : "")) throw error;
  });
  const unseen = await prisma.message.count({
    where: { conversationId: conversation.id, direction: "inbound", seenAt: null },
  });
  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastMessageAt: date, unread: unseen > 0 },
  });
  return "imported";
}

/** Stores drafts found in the mailbox as editable outbox drafts. */
async function importDraft(mailbox: MailboxRecord, parsed: Email): Promise<void> {
  const messageId = normalizedMessageId(parsed.messageId, mailbox.email);
  const dedupeKey = `imap-draft:${messageId}`;
  const toAddress = (parsed.to ?? []).map((address) => addressOf(address)?.email).filter(Boolean)[0] ?? "";
  const subject = (parsed.subject ?? "(No subject)").slice(0, 200);
  const body = (parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "")).slice(0, 10000);
  const existing = await prisma.emailOutbox.findUnique({ where: { dedupeKey } });
  if (existing) return;
  await prisma.emailOutbox.create({
    data: {
      workspaceId: mailbox.workspaceId as string,
      mailboxId: mailbox.id,
      toEmail: toAddress,
      ccEmails: addressListJson(parsed.cc),
      bccEmails: addressListJson(parsed.bcc),
      subject,
      body,
      htmlBody: parsed.html ? parsed.html.slice(0, 2_000_000) : null,
      kind: "draft",
      status: "draft",
      dedupeKey,
      createdById: mailbox.createdById ?? null,
    },
  });
}

type FolderKind = "inbox" | "sent" | "drafts";

async function folderState(mailbox: MailboxRecord, name: string, kind: FolderKind) {
  const existing = await prisma.mailboxFolder.findFirst({ where: { mailboxId: mailbox.id, name } });
  if (existing) return existing;
  return prisma.mailboxFolder.create({
    data: {
      workspaceId: mailbox.workspaceId as string,
      mailboxId: mailbox.id,
      name,
      kind,
      // Preserve the pre-platform cursor for the inbox only.
      lastUid: kind === "inbox" ? mailbox.lastUid : 0,
      uidValidity: kind === "inbox" ? mailbox.uidValidity : null,
    },
  });
}

async function syncFolder(
  mailbox: MailboxRecord,
  client: ImapFlow,
  name: string,
  kind: FolderKind,
  result: SyncResult,
): Promise<string | null> {
  const state = await folderState(mailbox, name, kind);
  const lock = await client.getMailboxLock(name);
  let lastError: string | null = null;
  try {
    const status = await client.status(name, { uidValidity: true, uidNext: true });
    if (!status) throw new Error("Could not read the folder status.");
    const validity = String(status.uidValidity ?? "");
    const uidNext = status.uidNext ?? 0;
    let fromUid = state.lastUid;
    if (!state.uidValidity || validity !== state.uidValidity || fromUid >= uidNext) {
      fromUid = Math.max(0, uidNext - 1 - INITIAL_SYNC_MESSAGES);
    }
    let maxUid = fromUid;
    if (uidNext > fromUid + 1) {
      const fetched: { uid: number; source: Buffer; seen: boolean }[] = [];
      for await (const item of client.fetch(`${fromUid + 1}:*`, { uid: true, source: true, flags: true })) {
        if (!item.uid || !item.source) continue;
        fetched.push({ uid: item.uid, source: item.source, seen: Boolean(item.flags?.has("\\Seen")) });
      }
      fetched.sort((a, b) => a.uid - b.uid);
      for (const item of fetched) {
        maxUid = Math.max(maxUid, item.uid);
        try {
          const parsed = await PostalMime.parse(item.source);
          if (kind === "inbox" && (await handleBounce(mailbox, parsed))) {
            result.bounces = (result.bounces ?? 0) + 1;
            result.skipped += 1;
            continue;
          }
          if (kind === "inbox") {
            const outcome = await importMessage(mailbox, parsed, new Date(), {
              uid: item.uid,
              folder: name,
              seen: item.seen,
            });
            if (outcome === "imported") result.imported += 1;
            else result.skipped += 1;
          } else if (kind === "sent") {
            const outcome = await importSentMessage(mailbox, parsed, { uid: item.uid, folder: name });
            if (outcome === "imported") result.imported += 1;
            else result.skipped += 1;
          } else {
            await importDraft(mailbox, parsed);
            result.imported += 1;
          }
        } catch (error) {
          result.errors += 1;
          lastError = error instanceof Error ? error.message.slice(0, 500) : "Could not import a message.";
          console.error("[mailbox-sync]", mailbox.id, name, lastError);
        }
      }
    }
    await prisma.mailboxFolder.update({
      where: { id: state.id },
      data: { lastUid: maxUid, uidValidity: validity, lastSyncAt: new Date(), lastSyncError: lastError },
    });
    if (kind === "inbox") {
      await prisma.mailbox.update({
        where: { id: mailbox.id },
        data: { lastUid: maxUid, uidValidity: validity },
      });
    }
    return lastError;
  } finally {
    lock.release();
  }
}

async function discoverSpecialFolder(client: ImapFlow, specialUse: string, fallback: string): Promise<string> {
  try {
    const folders = await client.list();
    const match = folders.find((folder) => {
      const uses = Array.isArray(folder.specialUse)
        ? folder.specialUse.map((value) => String(value))
        : [String(folder.specialUse ?? "")];
      return uses.includes(specialUse);
    });
    return match?.path ?? fallback;
  } catch {
    return fallback;
  }
}

/** Fetches new messages for one mailbox. Returns without work when another sync holds the lock. */
export async function syncMailbox(mailboxId: string): Promise<SyncResult & { locked?: boolean }> {
  const mailbox = (await prisma.mailbox.findUnique({ where: { id: mailboxId } })) as MailboxRecord | null;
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
    client = await imapClient(mailbox);
    await client.connect();

    lastError = await syncFolder(mailbox, client, mailbox.folder || "INBOX", "inbox", result);
    if (mailbox.syncSent) {
      const sent = await discoverSpecialFolder(client, "\\Sent", mailbox.sentFolder || "Sent");
      await syncFolder(mailbox, client, sent, "sent", result).catch((error) => {
        console.error("[mailbox-sync-sent]", mailbox.id, error instanceof Error ? error.message : error);
      });
    }
    if (mailbox.syncDrafts) {
      const drafts = await discoverSpecialFolder(client, "\\Drafts", mailbox.draftsFolder || "Drafts");
      await syncFolder(mailbox, client, drafts, "drafts", result).catch((error) => {
        console.error("[mailbox-sync-drafts]", mailbox.id, error instanceof Error ? error.message : error);
      });
    }

    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { lastSyncAt: new Date(), lastSyncError: lastError, syncLockedAt: null },
    });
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

/**
 * Pushes the read flag for one conversation's imported messages back to IMAP.
 * Best effort: a mail server that is unavailable must not fail the CRM action.
 */
export async function markConversationSeenInMailbox(conversationId: string): Promise<void> {
  const messages = await prisma.message.findMany({
    where: { conversationId, direction: "inbound", seenAt: null },
    select: { id: true, imapUid: true, imapFolder: true },
  });
  if (!messages.length) return;

  // Reading in the CRM is authoritative even when the mail server cannot be
  // reached or read-state sync is off; otherwise the thread turns unread again
  // on the next inbound message.
  const markSeen = async () => {
    await prisma.message.updateMany({
      where: { id: { in: messages.map((message) => message.id) } },
      data: { seenAt: new Date() },
    });
  };

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { mailboxId: true },
  });
  if (!conversation?.mailboxId) {
    await markSeen();
    return;
  }
  const mailbox = (await prisma.mailbox.findUnique({ where: { id: conversation.mailboxId } })) as MailboxRecord | null;
  const pushable = messages.filter((message) => message.imapUid);
  if (!mailbox || !mailbox.enabled || !mailbox.syncReadState || !pushable.length) {
    await markSeen();
    return;
  }

  let client: ImapFlow | null = null;
  try {
    client = await imapClient(mailbox);
    await client.connect();
    const byFolder = new Map<string, number[]>();
    for (const message of pushable) {
      if (!message.imapUid) continue;
      const folder = message.imapFolder ?? mailbox.folder ?? "INBOX";
      const list = byFolder.get(folder) ?? [];
      list.push(message.imapUid);
      byFolder.set(folder, list);
    }
    for (const [folder, uids] of byFolder) {
      const lock = await client.getMailboxLock(folder);
      try {
        await client.messageFlagsAdd(uids, ["\\Seen"], { uid: true });
      } finally {
        lock.release();
      }
    }
  } catch (error) {
    console.error("[mailbox-read-state]", mailbox.id, error instanceof Error ? error.message : error);
  } finally {
    await client?.logout().catch(() => undefined);
    await markSeen();
  }
}

let running = false;

/** Polls every enabled mailbox on a coarse interval; disabled with MAILBOX_SYNC=off. */
export function startMailboxScheduler() {
  if (process.env.MAILBOX_SYNC === "off") return () => undefined;
  const tick = async () => {
    if (running) return;
    running = true;
    const lease = "mailbox-sync";
    try {
      if (!(await acquireLease(lease, 10 * 60_000))) return;
      await prismaUnscoped.emailOutbox.updateMany({
        where: { status: "sending", lastAttemptAt: { lt: new Date(Date.now() - SENDING_TIMEOUT_MS) } },
        data: { status: "failed", error: "Delivery timed out. Retry from the Email outbox." },
      });
      const mailboxes = await prismaUnscoped.mailbox.findMany({
        where: { enabled: true, syncEnabled: true },
        select: { id: true, workspaceId: true },
      });
      for (const mailbox of mailboxes) {
        await renewLease(lease, 10 * 60_000);
        await runWithWorkspace(mailbox.workspaceId, () => syncMailbox(mailbox.id)).catch((error) => {
          console.error("[mailbox-scheduler]", mailbox.id, error instanceof Error ? error.message : error);
        });
      }
    } finally {
      await releaseLease(lease);
      running = false;
    }
  };
  const interval = Math.max(60_000, Number(process.env.MAILBOX_SYNC_INTERVAL_MS ?? 900_000) || 900_000);
  const timer = setInterval(() => void tick(), interval);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
