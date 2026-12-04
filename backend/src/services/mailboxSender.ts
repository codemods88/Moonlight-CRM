import crypto from "node:crypto";
import { currentWorkspaceId, prisma } from "../lib/prisma";
import { publishWorkspaceEvent } from "../lib/events";
import { deliverMail } from "../lib/mailClient";
import { createActivity } from "./activity";
import { audit } from "./recordWrite";

function rfcMessageId(mailboxEmail: string): string {
  const domain = mailboxEmail.split("@")[1] || "moonlight.local";
  return `<${crypto.randomUUID()}@${domain}>`;
}

export const MAX_SEND_ATTEMPTS = 5;
export const STALE_SEND_MS = 15 * 60_000;

const RETRYABLE_CODES = new Set([
  "ETIMEDOUT",
  "ETIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNECTION",
  "ESOCKET",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

/** Classifies a delivery error conservatively so only known transient failures auto-retry. */
export function classifyDeliveryFailure(error: unknown): { retryable: boolean; message: string } {
  const record = (error && typeof error === "object" ? error : {}) as {
    code?: string;
    responseCode?: number;
    message?: string;
  };
  const message = (record.message || "Email delivery failed.").slice(0, 500);
  // SMTP 4xx responses are transient; 5xx responses are permanent.
  if (typeof record.responseCode === "number") {
    return { retryable: record.responseCode >= 400 && record.responseCode < 500, message };
  }
  if (record.code && RETRYABLE_CODES.has(record.code)) return { retryable: true, message };
  return { retryable: false, message };
}

function retryDelayMs(attempt: number) {
  return Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 60 * 60_000);
}

function staleCutoff(now: Date) {
  return new Date(now.getTime() - STALE_SEND_MS);
}

/**
 * Recovers rows left in `sending` by a crashed process. These are marked for
 * review rather than automatic retry: a crash can happen after SMTP accepted
 * the message, so blindly resending could duplicate it.
 */
export async function recoverStaleOutboxSends(now = new Date()) {
  return prisma.emailOutbox.updateMany({
    where: {
      status: "sending",
      OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: staleCutoff(now) } }],
    },
    data: {
      status: "failed",
      failureType: "retryable",
      nextAttemptAt: null,
      error: "The previous send attempt was interrupted before it completed. Verify delivery before retrying.",
    },
  });
}

/** Delivers one queued email and mirrors the result into the conversation timeline. */
export async function sendOutboxEmail(outboxId: string, deliver: typeof deliverMail = deliverMail) {
  const email = await prisma.emailOutbox.findUnique({
    where: { id: outboxId },
    include: { mailbox: true },
  });
  if (!email) return null;
  if (email.status === "sent" || email.status === "discarded") return email;

  if (email.status === "sending") {
    const stale = !email.lastAttemptAt || email.lastAttemptAt.getTime() < staleCutoff(new Date()).getTime();
    if (stale) {
      const recovered = await recoverStaleOutboxSends();
      if (recovered.count) return prisma.emailOutbox.findUnique({ where: { id: email.id } });
    }
    // Another worker still owns the send, or it was just recovered for review.
    return email;
  }

  let mailbox = email.mailbox;
  if (!mailbox || !mailbox.enabled) {
    mailbox =
      (await prisma.mailbox.findFirst({
        where: { enabled: true, isDefault: true },
      })) ??
      (await prisma.mailbox.findFirst({
        where: { enabled: true },
        orderBy: { createdAt: "asc" },
      }));
  }
  if (!mailbox) throw new Error("Configure an enabled mailbox before sending email.");

  const messageId = email.rfcMessageId ?? rfcMessageId(mailbox.email);
  const now = new Date();
  const claimed = await prisma.emailOutbox.updateMany({
    where: {
      id: email.id,
      status: { in: ["queued", "failed"] },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
    data: {
      status: "sending",
      mailboxId: mailbox.id,
      rfcMessageId: messageId,
      attempts: { increment: 1 },
      lastAttemptAt: now,
      failureType: null,
      nextAttemptAt: null,
      error: null,
    },
  });
  if (!claimed.count) return prisma.emailOutbox.findUnique({ where: { id: email.id } });
  const attempt = email.attempts + 1;

  try {
    await deliver(mailbox, {
      to: email.toEmail,
      subject: email.subject,
      text: email.body,
      messageId,
      inReplyTo: email.inReplyTo,
      references: email.references,
    });

    const updated = await prisma.emailOutbox.update({
      where: { id: email.id },
      data: { status: "sent", sentAt: new Date(), error: null, failureType: null, nextAttemptAt: null },
    });

    if (email.conversationId) {
      const conversation = await prisma.conversation.findUnique({
        where: { id: email.conversationId },
        select: { id: true, contactId: true, contact: { select: { companyId: true } } },
      });
      if (conversation) {
        const existing = await prisma.message.findFirst({
          where: { conversationId: conversation.id, externalId: messageId },
        });
        if (!existing) {
          const author = email.createdById
            ? await prisma.user.findUnique({ where: { id: email.createdById }, select: { name: true } })
            : null;
          await prisma.message.create({
            data: {
              conversationId: conversation.id,
              direction: "outbound",
              kind: "email",
              body: email.body,
              authorName: author?.name ?? mailbox.fromName,
              authorId: email.createdById ?? null,
              subject: email.subject,
              fromEmail: mailbox.email,
              toEmail: email.toEmail,
              externalId: messageId,
              status: "sent",
              createdAt: now,
            },
          });
          await createActivity({
            type: "email",
            title: `Email sent: ${email.subject}`,
            body: email.body,
            subject: email.subject,
            direction: "outbound",
            occurredAt: now,
            ownerId: email.createdById ?? null,
            meta: {
              conversationId: conversation.id,
              mailboxId: mailbox.id,
              messageId,
              delivery: "sent",
            },
            associations: [
              { recordType: "contact", recordId: conversation.contactId },
              ...(conversation.contact.companyId
                ? [{ recordType: "company" as const, recordId: conversation.contact.companyId }]
                : []),
            ],
          });
        }
        await prisma.conversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: now, unread: false, status: "open" },
        });
        await publishWorkspaceEvent(
          mailbox.workspaceId,
          "inbox",
          { conversationId: conversation.id, mailboxId: mailbox.id },
          { mailboxId: mailbox.id },
        );
      }
    }

    if (email.createdById) {
      await audit(
        email.createdById,
        "email.sent",
        "email",
        email.id,
        `Sent “${email.subject}” to ${email.toEmail}`,
        { mailboxId: mailbox.id },
      );
    }
    return updated;
  } catch (error) {
    const failure = classifyDeliveryFailure(error);
    const retryable = failure.retryable && attempt < MAX_SEND_ATTEMPTS;
    await prisma.emailOutbox.update({
      where: { id: email.id },
      data: {
        status: "failed",
        failureType: retryable ? "retryable" : "permanent",
        nextAttemptAt: retryable ? new Date(Date.now() + retryDelayMs(attempt)) : null,
        error: failure.message,
      },
    });
    throw error;
  }
}

/** Sends immediately only when the workspace has opted into automatic delivery. */
export async function maybeAutoSend(outboxId: string, mailboxId: string | null): Promise<void> {
  if (!mailboxId) return;
  const workspace = await prisma.workspace.findUnique({
    where: { id: currentWorkspaceId() },
    select: { mailboxSendMode: true },
  });
  if (workspace?.mailboxSendMode !== "automatic") return;
  await sendOutboxEmail(outboxId);
}
