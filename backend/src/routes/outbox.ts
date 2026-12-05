import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireUser } from "../lib/http";
import { queueEmail } from "../services/emailOutbox";
import { sendOutboxEmail } from "../services/mailboxSender";
import { audit } from "../services/recordWrite";
import { mailboxIdsForLevel, requireMailboxAccess, resolveSendableMailbox } from "../lib/mailboxAccess";
import { assertSendableFrom } from "../lib/sendableFrom";
import { emailAddress, emailList, optionalString, requiredString } from "../lib/validate";
import {
  MAX_OUTBOUND_ATTACHMENT_BYTES,
  MAX_OUTBOUND_ATTACHMENTS,
  inspectAttachment,
  storeAttachmentBytes,
} from "../services/attachmentStore";

const outbox = new Hono();

const OUTBOX_STATUSES = ["queued", "sending", "sent", "failed", "discarded", "blocked", "draft"];

outbox.get("/outbox", async (c) => {
  try {
    const { user } = await requireUser(c);
    const status = c.req.query("status");
    const outboxMailboxes = await mailboxIdsForLevel(user, "reply");
    const scope = outboxMailboxes
      ? { AND: [{ OR: [{ mailboxId: null }, { mailboxId: { in: outboxMailboxes } }] }] }
      : {};
    const rows = await prisma.emailOutbox.findMany({
      where: { ...scope, ...(status ? { status } : {}) },
      include: {
        mailbox: { select: { id: true, name: true, email: true } },
        attachments: { select: { id: true, filename: true, contentType: true, size: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const counts = await Promise.all(
      OUTBOX_STATUSES.map(async (key) => [
        key,
        await prisma.emailOutbox.count({ where: { ...scope, status: key } }),
      ] as const),
    );
    return c.json({ emails: rows, counts: Object.fromEntries(counts) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.post("/outbox/attachments", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.parseBody();
    const file = Object.values(body).find((value): value is File => value instanceof File);
    if (!file) return jsonError(c, 400, "Choose a file to attach.");
    if (file.size > MAX_OUTBOUND_ATTACHMENT_BYTES) {
      return jsonError(c, 400, "Attachments must be 10 MB or smaller.");
    }
    const pending = await prisma.emailOutboxAttachment.count({
      where: { workspaceId: user.workspaceId as string, outboxId: null, createdAt: { gte: new Date(Date.now() - 86_400_000) } },
    });
    if (pending >= MAX_OUTBOUND_ATTACHMENTS * 5) {
      return jsonError(c, 429, "Too many unattached uploads. Send or remove the ones you have.");
    }
    const filename = file.name.slice(0, 200) || "attachment";
    const contentType = (file.type || "application/octet-stream").slice(0, 120);
    const bytes = Buffer.from(await file.arrayBuffer());
    const inspection = inspectAttachment(filename, contentType, bytes);
    if (inspection.status === "quarantined") {
      return jsonError(c, 400, inspection.detail ?? "That file type is not allowed.");
    }
    const stored = await storeAttachmentBytes(bytes);
    const row = await prisma.emailOutboxAttachment.create({
      data: {
        workspaceId: user.workspaceId as string,
        filename,
        contentType,
        size: bytes.length,
        content: new Uint8Array(stored.content),
        storageKey: stored.storageKey,
        sha256: stored.sha256,
        scanStatus: inspection.status,
        scanDetail: inspection.detail,
      },
    });
    return c.json(
      { attachment: { id: row.id, filename: row.filename, contentType: row.contentType, size: row.size } },
      201,
    );
  } catch (error) {
    return handleRouteError(c, error);
  }
});

function htmlValue(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const html = String(value);
  if (html.length > 100_000) throw new HttpError(400, "That HTML message is too large.");
  return html;
}

function scheduledValue(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new HttpError(400, "Enter a valid schedule time.");
  const now = Date.now();
  if (date.getTime() < now - 60_000) throw new HttpError(400, "Schedule a time in the future.");
  if (date.getTime() > now + 365 * 86_400_000) {
    throw new HttpError(400, "Schedule a time within the next year.");
  }
  return date;
}

function attachmentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((entry) => String(entry)).filter(Boolean))].slice(0, MAX_OUTBOUND_ATTACHMENTS);
}

outbox.post("/outbox", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const idempotencyKey = String(c.req.header("Idempotency-Key") ?? body.dedupeKey ?? "")
      .trim()
      .slice(0, 120);
    const requestedMailboxId = body.mailboxId ? String(body.mailboxId) : null;
    const mailbox = await resolveSendableMailbox(user, requestedMailboxId);
    if (requestedMailboxId && !mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    if (!mailbox && user.role !== "super_admin") {
      return jsonError(c, 403, "No mailbox is assigned to you. Ask a Super Admin for access.");
    }
    const draft = body.status === "draft";
    const scheduled = draft ? null : scheduledValue(body.scheduledAt);
    // A scheduled message is stored as a draft first so queueEmail cannot
    // auto-send it; it becomes queued once scheduledAt is attached.
    const draftLike = draft || Boolean(scheduled);
    const toEmail = body.toEmail ? emailAddress(body.toEmail) : draft ? "" : emailAddress(body.toEmail);
    if (scheduled && !toEmail) return jsonError(c, 400, "Enter a recipient before scheduling.");
    const ccEmails = emailList(body.ccEmails ?? body.cc, "CC").filter((entry) => entry !== toEmail);
    const bccEmails = emailList(body.bccEmails ?? body.bcc, "BCC").filter(
      (entry) => entry !== toEmail && !ccEmails.includes(entry),
    );
    // Forwarding (and any compose-from-thread flow) may attach the outbox row
    // to a thread, but only when the conversation is in this workspace and uses
    // the same mailbox the caller is allowed to send from.
    let conversationId: string | null = null;
    let conversationContactId: string | null = null;
    if (body.conversationId) {
      const conversation = await prisma.conversation.findFirst({
        where: {
          id: String(body.conversationId),
          ...(mailbox ? { mailboxId: mailbox.id } : {}),
        },
        select: { id: true, contactId: true },
      });
      if (!conversation) return jsonError(c, 404, "That conversation could not be found for this mailbox.");
      conversationId = conversation.id;
      conversationContactId = conversation.contactId;
    }
    const email = await queueEmail({
      toEmail,
      ccEmails,
      bccEmails,
      mailboxId: mailbox?.id ?? null,
      subject: requiredString(body.subject ?? (draft ? "(No subject)" : ""), "Subject", 200),
      body: String(body.body ?? "").slice(0, 10000) || (draft ? "" : requiredString(body.body, "Message", 10000)),
      htmlBody: htmlValue(body.htmlBody),
      fromEmail: optionalString(body.fromEmail, "From address", 200),
      status: draftLike ? "draft" : "queued",
      kind: draft ? "draft" : "manual",
      conversationId,
      contactId: body.contactId ? String(body.contactId) : conversationContactId,
      createdById: user.id,
      attachmentIds: attachmentIds(body.attachmentIds),
      dedupeKey: idempotencyKey ? `manual-outbox:${user.id}:${idempotencyKey}` : null,
    });
    await audit(
      user.id,
      email.status === "blocked"
        ? "email.blocked"
        : email.status === "draft"
          ? "email.draft_saved"
          : "email.queued",
      "email",
      email.id,
      email.status === "blocked"
        ? `Blocked an outbound email: ${email.blockedReason ?? "policy"}`
        : `Queued email “${email.subject}”`,
      { mailboxId: mailbox?.id ?? null, status: email.status },
    );
    if (email.status === "blocked") {
      return jsonError(c, 400, email.blockedReason ?? "That message was blocked before sending.");
    }
    if (scheduled) {
      // A dedupe key can return an already-sent row; never resurrect it.
      if (email.status !== "draft") return c.json({ email }, 201);
      const queued = await prisma.emailOutbox.update({
        where: { id: email.id },
        data: { status: "queued", scheduledAt: scheduled },
      });
      return c.json({ email: queued, scheduled: true }, 201);
    }
    return c.json({ email }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.post("/outbox/:id/send", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailOutbox.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, mailboxId: true, status: true, createdById: true, scheduledAt: true },
    });
    if (!existing) return jsonError(c, 404, "That queued email could not be found.");
    if (existing.mailboxId) {
      await requireMailboxAccess(user, existing.mailboxId, existing.status === "failed" ? "manage" : "reply");
    } else if (user.role !== "super_admin" && user.role !== "admin") {
      return jsonError(c, 403, "You do not have permission to send that email.");
    }
    if (existing.status === "draft" && existing.createdById && existing.createdById !== user.id) {
      const level = existing.mailboxId
        ? await requireMailboxAccess(user, existing.mailboxId, "manage")
        : "manage";
      if (level !== "manage") return jsonError(c, 403, "Only the author or a mailbox manager can send this draft.");
    }
    if (existing.scheduledAt && existing.scheduledAt.getTime() > Date.now() + 60_000) {
      return jsonError(c, 400, "This email is scheduled for later. Wait for its send time or clear the schedule.");
    }
    if (existing.status === "draft") {
      await prisma.emailOutbox.update({ where: { id: existing.id }, data: { status: "queued" } });
    }
    // A blocked row can be retried after the cause is fixed; sendOutboxEmail
    // re-runs suppression, DLP and attachment checks before claiming it.
    if (existing.status === "blocked") {
      await prisma.emailOutbox.update({
        where: { id: existing.id },
        data: { status: "queued", blockedReason: null, failureType: null, error: null, nextAttemptAt: null },
      });
    }
    const email = await sendOutboxEmail(existing.id);
    if (!email) return jsonError(c, 404, "That queued email could not be found.");
    if (email.status === "failed" && email.error) {
      return jsonError(c, email.failureType === "retryable" ? 429 : 400, email.blockedReason ?? email.error);
    }
    return c.json({ email });
  } catch (error) {
    if (error instanceof HttpError) return handleRouteError(c, error);
    if (error instanceof Error) return jsonError(c, 400, error.message);
    return handleRouteError(c, error);
  }
});

outbox.patch("/outbox/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailOutbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That queued email could not be found.");
    const editable = existing.status === "draft" && existing.createdById === user.id;
    if (existing.mailboxId) {
      await requireMailboxAccess(user, existing.mailboxId, editable ? "reply" : "manage");
    } else if (!editable && user.role !== "super_admin" && user.role !== "admin") {
      return jsonError(c, 403, "You do not have permission to update that email.");
    }
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.EmailOutboxUpdateInput = {};
    if (body.subject !== undefined) data.subject = requiredString(body.subject, "Subject", 200);
    if (body.body !== undefined) data.body = requiredString(body.body, "Message", 10000);
    if (body.htmlBody !== undefined) data.htmlBody = htmlValue(body.htmlBody);
    if (body.scheduledAt !== undefined) data.scheduledAt = scheduledValue(body.scheduledAt);
    if (body.toEmail !== undefined) data.toEmail = emailAddress(body.toEmail);
    if (body.fromEmail !== undefined) {
      const mailbox = existing.mailboxId
        ? await prisma.mailbox.findUnique({ where: { id: existing.mailboxId }, select: { email: true, aliases: true } })
        : null;
      if (!mailbox) return jsonError(c, 400, "Choose a mailbox before setting the sender address.");
      data.fromEmail = assertSendableFrom(mailbox, optionalString(body.fromEmail, "From address", 200));
    }
    if (body.ccEmails !== undefined || body.cc !== undefined) {
      const cc = emailList(body.ccEmails ?? body.cc, "CC");
      data.ccEmails = cc.length ? JSON.stringify(cc) : null;
    }
    if (body.bccEmails !== undefined || body.bcc !== undefined) {
      const bcc = emailList(body.bccEmails ?? body.bcc, "BCC");
      data.bccEmails = bcc.length ? JSON.stringify(bcc) : null;
    }
    if (body.status !== undefined) {
      const status = String(body.status);
      if (!["queued", "sent", "discarded", "failed", "draft", "blocked"].includes(status)) {
        return jsonError(c, 400, "Choose a valid outbox status.");
      }
      if (existing.status === "sent" && status !== "sent") {
        return jsonError(c, 400, "A sent email cannot be moved back to the queue.");
      }
      data.status = status;
      data.sentAt = status === "sent" ? new Date() : null;
      if (status === "queued") {
        data.failureType = null;
        data.nextAttemptAt = null;
        data.error = null;
        data.blockedReason = null;
      }
    }
    if (body.attachmentIds !== undefined) {
      await prisma.emailOutboxAttachment.updateMany({
        where: { id: { in: attachmentIds(body.attachmentIds) }, workspaceId: existing.workspaceId, outboxId: null },
        data: { outboxId: existing.id },
      });
    }
    if (!Object.keys(data).length && body.attachmentIds === undefined) {
      return jsonError(c, 400, "Nothing to update.");
    }
    const email = await prisma.emailOutbox.update({
      where: { id: existing.id },
      data,
      include: { attachments: { select: { id: true, filename: true, contentType: true, size: true } } },
    });
    if (body.status !== undefined && body.status !== existing.status) {
      await audit(user.id, "email.status_changed", "email", email.id, `Moved email to ${email.status}`, {
        from: existing.status,
        to: email.status,
        mailboxId: email.mailboxId,
      });
    } else {
      await audit(user.id, "email.updated", "email", email.id, `Updated email “${email.subject}”`, {
        fields: Object.keys(data),
        mailboxId: email.mailboxId,
      });
    }
    return c.json({ email });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default outbox;
