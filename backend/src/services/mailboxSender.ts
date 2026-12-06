import crypto from "node:crypto";
import { currentWorkspaceId, prisma } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { publishWorkspaceEvent } from "../lib/events";
import { deliverMail, type SendAttachment } from "../lib/mailClient";
import { assertSendableFrom } from "../lib/sendableFrom";
import { unsubscribeToken } from "../lib/deliverability";
import { createActivity } from "./activity";
import { audit } from "./recordWrite";
import { recordFirstResponse } from "./mailboxRouting";
import { readAttachmentBytes } from "./attachmentStore";
import {
  applySignature,
  applySignatureHtml,
  checkDlp,
  findSuppressedRecipient,
  mailboxRateLimit,
  signatureText,
} from "./mailboxPolicy";
import { releaseUsage, reserveUsage, usagePeriod } from "./usage";

function rfcMessageId(mailboxEmail: string): string {
  const domain = mailboxEmail.split("@")[1] || "moonlight.local";
  return `<${crypto.randomUUID()}@${domain}>`;
}

export const MAX_SEND_ATTEMPTS = 5;

/** cc/bcc are stored as JSON so a message can carry several recipients. */
function parseStoredAddresses(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)).filter(Boolean) : [];
  } catch {
    return [];
  }
}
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
  const stale = await prisma.emailOutbox.findMany({
    where: {
      status: "sending",
      OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: staleCutoff(now) } }],
    },
    select: { id: true },
  });
  let count = 0;
  for (const row of stale) {
    // A journal row proves SMTP may already have accepted the message. Never
    // make that retryable automatically: a resend could duplicate the email.
    const attempt = await prisma.emailSendAttempt.findFirst({
      where: { outboxId: row.id, status: { in: ["started", "accepted"] } },
      orderBy: { attempt: "desc" },
    });
    if (attempt) {
      await prisma.emailSendAttempt.update({
        where: { id: attempt.id },
        data: { status: "uncertain", finishedAt: now, error: "Delivery outcome unknown after an interrupted send." },
      });
      const updated = await prisma.emailOutbox.updateMany({
        where: { id: row.id, status: "sending" },
        data: {
          status: "failed",
          failureType: "uncertain",
          nextAttemptAt: null,
          error:
            "Delivery outcome is uncertain: the send was interrupted after SMTP may have accepted it. Verify the recipient before retrying.",
        },
      });
      count += updated.count;
      continue;
    }
    const updated = await prisma.emailOutbox.updateMany({
      where: { id: row.id, status: "sending" },
      data: {
        status: "failed",
        failureType: "retryable",
        nextAttemptAt: null,
        error: "The previous send attempt was interrupted before it completed. Verify delivery before retrying.",
      },
    });
    count += updated.count;
  }
  return { count };
}

async function loadOutboundAttachments(outboxId: string): Promise<SendAttachment[]> {
  const rows = await prisma.emailOutboxAttachment.findMany({ where: { outboxId } });
  const attachments: SendAttachment[] = [];
  for (const row of rows) {
    if (row.scanStatus === "quarantined") {
      throw new Error(`Attachment “${row.filename}” was quarantined and cannot be sent.`);
    }
    attachments.push({
      filename: row.filename,
      contentType: row.contentType,
      content: await readAttachmentBytes(row),
    });
  }
  return attachments;
}

function unsubscribeHeaders(workspaceId: string, email: string) {
  const origin = process.env.APP_ORIGIN?.replace(/\/+$/, "");
  if (!origin) return undefined;
  const link = `${origin}/api/unsubscribe/${unsubscribeToken(workspaceId, email)}`;
  return {
    "List-Unsubscribe": `<${link}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

function blockedResult(
  row: { id: string },
  reason: string,
  extra: { failureType?: string; nextAttemptAt?: Date | null; permanent?: boolean } = {},
) {
  const permanent = extra.permanent ?? true;
  return prisma.emailOutbox.update({
    where: { id: row.id },
    data: {
      status: "failed",
      // Only a permanent block is sticky. A mailbox rate limit must stay
      // eligible for the scheduler once the window reopens.
      blockedReason: permanent ? reason : null,
      error: reason,
      failureType: extra.failureType ?? "permanent",
      nextAttemptAt: extra.nextAttemptAt ?? null,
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
  if (email.status === "blocked" || email.status === "draft") return email;
  if (email.blockedReason) return email;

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
    // A queued message bound to a mailbox must not silently leave through a
    // different address. Fallback is only for legacy rows with no mailbox at
    // all, so disabling a mailbox cannot change the sender identity.
    if (email.mailboxId) {
      return blockedResult(email, "The mailbox for this message is disabled or unavailable.");
    }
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
  const fromEmail = assertSendableFrom(mailbox, email.fromEmail);

  // Suppression and DLP are checked before claiming so a blocked address never
  // consumes an attempt or advances a sequence.
  const ccEmails = parseStoredAddresses(email.ccEmails);
  const bccEmails = parseStoredAddresses(email.bccEmails);
  const suppression = await findSuppressedRecipient(
    email.workspaceId,
    [email.toEmail, ...ccEmails, ...bccEmails],
    email.kind === "sequence" ? "marketing" : "transactional",
  );
  if (suppression) {
    return blockedResult(email, `Suppressed address (${suppression.reason}).`);
  }
  const dlp = await checkDlp(email.workspaceId, `${email.subject}\n${email.body}\n${email.htmlBody ?? ""}`);
  if (dlp && dlp.rule.action === "block") {
    return blockedResult(email, `Blocked by data-loss rule: ${dlp.rule.label}.`);
  }
  const quarantined = await prisma.emailOutboxAttachment.findFirst({
    where: { outboxId: email.id, scanStatus: "quarantined" },
    select: { filename: true },
  });
  if (quarantined) {
    return blockedResult(email, `Attachment “${quarantined.filename}” was quarantined and cannot be sent.`);
  }

  const limit = await mailboxRateLimit(mailbox.id, {
    maxPerHour: mailbox.maxPerHour,
    maxPerDay: mailbox.maxPerDay,
  });
  if (limit.limited) {
    return blockedResult(email, limit.reason ?? "Mailbox sending limit reached.", {
      failureType: "retryable",
      nextAttemptAt: limit.retryAt ?? new Date(Date.now() + 15 * 60_000),
      permanent: false,
    });
  }

  let reservation: Awaited<ReturnType<typeof reserveUsage>> | null = null;
  try {
    reservation = await reserveUsage(email.workspaceId, "emails.sent", 1);
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) {
      // Keep the row retryable so it can leave when the next monthly allowance
      // starts, without silently dropping a scheduled or sequence message.
      return blockedResult(email, error.message, {
        failureType: "retryable",
        nextAttemptAt: usagePeriod().end,
        permanent: false,
      });
    }
    throw error;
  }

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
      blockedReason: null,
    },
  });
  if (!claimed.count) {
    await releaseUsage(reservation).catch(() => undefined);
    return prisma.emailOutbox.findUnique({ where: { id: email.id } });
  }
  const attempt = email.attempts + 1;
  let delivered = false;

  try {
    // Journal the attempt before SMTP. If this process dies mid-send, recovery
    // sees the row and refuses an automatic resend.
    await prisma.emailSendAttempt.create({
      data: {
        workspaceId: email.workspaceId,
        outboxId: email.id,
        attempt,
        messageId,
        status: "started",
      },
    });
    const author = email.createdById
      ? await prisma.user.findUnique({
          where: { id: email.createdById },
          select: { name: true, emailSignature: true },
        })
      : null;
    const signature = signatureText(mailbox, author);
    const body = applySignature(email.body, signature);
    const html = applySignatureHtml(email.htmlBody ?? null, signature);
    const attachments = await loadOutboundAttachments(email.id);

    await deliver(mailbox, {
      to: email.toEmail,
      cc: ccEmails,
      bcc: bccEmails,
      subject: email.subject,
      text: body,
      messageId,
      inReplyTo: email.inReplyTo,
      references: email.references,
      html,
      fromEmail,
      attachments,
      headers: email.kind === "sequence" ? unsubscribeHeaders(email.workspaceId, email.toEmail) : undefined,
    });
    delivered = true;

    await prisma.emailSendAttempt.updateMany({
      where: { outboxId: email.id, attempt, status: "started" },
      data: { status: "accepted", finishedAt: new Date() },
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
          await prisma.message.create({
            data: {
              conversationId: conversation.id,
              direction: "outbound",
              kind: "email",
              body,
              htmlBody: html,
              authorName: author?.name ?? mailbox.fromName,
              authorId: email.createdById ?? null,
              subject: email.subject,
              fromEmail: fromEmail ?? mailbox.email,
              toEmail: email.toEmail,
              ccEmails: email.ccEmails,
              bccEmails: email.bccEmails,
              externalId: messageId,
              status: "sent",
              seenAt: now,
              createdAt: now,
            },
          });
          await createActivity({
            type: "email",
            title: `Email sent: ${email.subject}`,
            body,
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
        // Replying does not mark older unseen inbound mail as read.
        const unseen = await prisma.message.count({
          where: { conversationId: conversation.id, direction: "inbound", seenAt: null },
        });
        await prisma.conversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: now, unread: unseen > 0, status: "open" },
        });
        if (email.kind === "reply") {
          await recordFirstResponse(conversation.id, now).catch(() => undefined);
        }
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
    if (!delivered) await releaseUsage(reservation).catch(() => undefined);
    const failure = classifyDeliveryFailure(error);
    const retryable = failure.retryable && attempt < MAX_SEND_ATTEMPTS;
    await prisma.emailSendAttempt.updateMany({
      where: { outboxId: email.id, attempt },
      data: { status: "failed", finishedAt: new Date(), error: failure.message.slice(0, 500) },
    });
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
