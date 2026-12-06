import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { audit, ensureUser } from "../services/recordWrite";
import { createActivity } from "../services/activity";
import { queueEmail } from "../services/emailOutbox";
import { markConversationSeenInMailbox } from "../services/mailboxSync";
import { recordFirstResponse } from "../services/mailboxRouting";
import { accessibleMailboxIds, canManageMailbox, hasMailboxAccess, requireMailboxAccess } from "../lib/mailboxAccess";
import { emailList, enumValue, requiredString } from "../lib/validate";
import { getWorkspaceBehavior } from "../lib/workspaceBehavior";
import { publishWorkspaceEvent } from "../lib/events";

const conversations = new Hono();

/**
 * Shared-inbox reads are auditable, but a chatty client should not create one
 * row per poll. Collapse repeated views by the same user into five minutes.
 */
async function recordConversationView(userId: string, conversationId: string, subject: string) {
  const since = new Date(Date.now() - 5 * 60_000);
  const recent = await prisma.auditLog.findFirst({
    where: {
      actorId: userId,
      action: "conversation.viewed",
      entityType: "conversation",
      entityId: conversationId,
      createdAt: { gte: since },
    },
    select: { id: true },
  });
  if (recent) return;
  await audit(userId, "conversation.viewed", "conversation", conversationId, `Viewed ${subject}`);
}

conversations.get("/conversations", async (c) => {
  try {
    const { user } = await requireUser(c);
    const folder = c.req.query("folder") ?? "all";
    const q = (c.req.query("q") ?? "").trim();
    const sort = c.req.query("sort") === "oldest" ? "asc" : "desc";
    const mailboxId = c.req.query("mailboxId") || undefined;
    const allowedMailboxes = await accessibleMailboxIds(user);
    if (mailboxId && allowedMailboxes && !allowedMailboxes.includes(mailboxId)) {
      return jsonError(c, 404, "That mailbox could not be found.");
    }

    const where: Prisma.ConversationWhereInput = {};
    if (mailboxId) where.mailboxId = mailboxId;
    if (allowedMailboxes) {
      where.AND = [{ OR: [{ mailboxId: null }, { mailboxId: { in: allowedMailboxes } }] }];
    }
    if (folder === "unassigned") where.assigneeId = null;
    if (folder === "assigned") where.assigneeId = { not: null };
    if (folder === "mine") where.assigneeId = user.id;
    if (folder === "following") where.assigneeId = user.id;
    if (folder === "open") where.status = "open";
    if (folder === "closed") where.status = "closed";
    if (folder === "unread") where.unread = true;
    // Spam is reviewed in the mailbox quarantine, never mixed into the inbox
    // or its unread/assigned counts.
    if (!where.status) where.status = { not: "spam" };
    if (q) {
      where.OR = [
        { subject: { contains: q } },
        { contact: { firstName: { contains: q } } },
        { contact: { lastName: { contains: q } } },
      ];
    }

    const rows = await prisma.conversation.findMany({
      where,
      include: {
        contact: { select: { id: true, firstName: true, lastName: true, email: true } },
        assignee: { select: { id: true, name: true, image: true } },
        mailbox: { select: { id: true, name: true, email: true } },
        messages: {
          where: { spamStatus: { not: "quarantined" } },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: [{ lastMessageAt: sort }],
      take: 100,
    });

    const counts = await Promise.all(
      ["all", "unassigned", "mine", "open", "closed", "unread"].map(async (key) => {
        const countWhere: Prisma.ConversationWhereInput =
          key === "all"
            ? {}
            : key === "unassigned"
              ? { assigneeId: null }
              : key === "mine"
                ? { assigneeId: user.id }
                : key === "unread"
                  ? { unread: true }
                  : { status: key };
        if (!countWhere.status) countWhere.status = { not: "spam" };
        if (mailboxId) countWhere.mailboxId = mailboxId;
        if (allowedMailboxes) {
          countWhere.AND = [{ OR: [{ mailboxId: null }, { mailboxId: { in: allowedMailboxes } }] }];
        }
        return [key, await prisma.conversation.count({ where: countWhere })] as const;
      }),
    );

    return c.json({
      conversations: rows.map((row) => ({
        id: row.id,
        subject: row.subject,
        channel: row.channel,
        status: row.status,
        unread: row.unread,
        lastMessageAt: row.lastMessageAt,
        contact: row.contact,
        assignee: row.assignee,
        mailbox: row.mailbox,
        preview: row.messages[0]?.body.slice(0, 140) ?? "",
        previewDirection: row.messages[0]?.direction ?? "inbound",
      })),
      counts: Object.fromEntries(counts),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.get("/conversations/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      include: {
        contact: {
          include: {
            primaryCompany: { select: { id: true, name: true, city: true } },
            primaryDeal: {
              where: { deletedAt: null },
              select: { id: true, name: true, amount: true, stage: { select: { name: true } } },
              take: 5,
            },
            tickets: {
              include: { ticket: { select: { id: true, name: true, status: true } } },
              take: 5,
            },
          },
        },
        assignee: { select: { id: true, name: true, image: true } },
        mailbox: { select: { id: true, name: true, email: true } },
        messages: {
          where: { spamStatus: { not: "quarantined" } },
          orderBy: { createdAt: "asc" },
          include: { attachments: { select: { id: true, filename: true, contentType: true, size: true } } },
        },
      },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    if (conversation.mailboxId) {
      await requireMailboxAccess(user, conversation.mailboxId, conversation.status === "spam" ? "manage" : "view");
    }
    await recordConversationView(user.id, conversation.id, conversation.subject).catch(() => undefined);
    return c.json({ conversation });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.patch("/conversations/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const existing = await prisma.conversation.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That conversation could not be found.");
    const accessLevel = existing.mailboxId ? await requireMailboxAccess(user, existing.mailboxId, "view") : "manage";
    const body = await c.req.json().catch(() => ({}));
    if (body.assigneeId !== undefined && !canManageMailbox(accessLevel)) {
      return jsonError(c, 403, "You need manage access to assign mailbox conversations.");
    }
    if (body.legalHold !== undefined && !canManageMailbox(accessLevel)) {
      return jsonError(c, 403, "You need manage access to change the legal hold on this conversation.");
    }
    if (body.status !== undefined && !canManageMailbox(accessLevel)) {
      return jsonError(c, 403, "You need manage access to close or reopen this conversation.");
    }
    const data: Prisma.ConversationUpdateInput = { userModified: true };
    let nextAssigneeId: string | undefined;
    if (body.status !== undefined) data.status = enumValue(body.status, ["open", "closed"] as const, "Status");
    if (body.assigneeId !== undefined) {
      nextAssigneeId =
        body.assigneeId === null || body.assigneeId === ""
          ? undefined
          : await ensureUser(String(body.assigneeId));
      if (nextAssigneeId && existing.mailboxId) {
        const target = await prisma.user.findUnique({ where: { id: nextAssigneeId }, select: { id: true, role: true } });
        if (!target || !(await hasMailboxAccess(target, existing.mailboxId, "view"))) {
          return jsonError(c, 400, "That user does not have access to this mailbox.");
        }
      }
      data.assignee = nextAssigneeId
        ? { connect: { id: nextAssigneeId } }
        : { disconnect: true };
    }
    if (body.unread !== undefined) data.unread = Boolean(body.unread);
    if (body.legalHold !== undefined) data.legalHold = Boolean(body.legalHold);
    const updated = await prisma.conversation.update({
      where: { id: existing.id },
      data,
      include: { contact: { select: { id: true, firstName: true, lastName: true } }, assignee: { select: { id: true, name: true } } },
    });
    if (body.unread === false) {
      await markConversationSeenInMailbox(existing.id).catch(() => undefined);
    }
    if (
      behavior.notifyInbox &&
      nextAssigneeId &&
      nextAssigneeId !== existing.assigneeId &&
      nextAssigneeId !== user.id &&
      user.workspaceId
    ) {
      const notification = await prisma.notification.upsert({
        where: { dedupeKey: `conversation-assigned:${existing.id}:${nextAssigneeId}` },
        create: {
          workspaceId: user.workspaceId,
          userId: nextAssigneeId,
          type: "conversation_assigned",
          title: `Conversation assigned: ${existing.subject}`,
          body: `${user.name} assigned this conversation to you.`,
          link: `/inbox?conversation=${existing.id}`,
          mailboxId: existing.mailboxId,
          dedupeKey: `conversation-assigned:${existing.id}:${nextAssigneeId}`,
        },
        update: {},
      });
      await publishWorkspaceEvent(
        user.workspaceId,
        "notification",
        { id: notification.id },
        { userId: nextAssigneeId },
      );
    }
    await audit(user.id, "conversation.updated", "conversation", existing.id, `Updated conversation ${existing.subject}`);
    return c.json({ conversation: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.patch("/conversations/:id/messages/:messageId/legal-hold", async (c) => {
  try {
    const { user } = await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, subject: true, mailboxId: true },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    if (conversation.mailboxId) await requireMailboxAccess(user, conversation.mailboxId, "manage");
    const message = await prisma.message.findFirst({
      where: { id: c.req.param("messageId"), conversationId: conversation.id },
      select: { id: true },
    });
    if (!message) return jsonError(c, 404, "That message could not be found in this conversation.");
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.legalHold !== "boolean") {
      return jsonError(c, 400, "Choose whether this message is under legal hold.");
    }
    await prisma.message.update({ where: { id: message.id }, data: { legalHold: body.legalHold } });
    await audit(
      user.id,
      "conversation.message_legal_hold",
      "message",
      message.id,
      `${body.legalHold ? "Placed" : "Removed"} a message hold in ${conversation.subject}`,
      { conversationId: conversation.id },
    );
    return c.json({ ok: true, messageId: message.id, legalHold: body.legalHold });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.post("/conversations/:id/read", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.conversation.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That conversation could not be found.");
    if (existing.mailboxId) await requireMailboxAccess(user, existing.mailboxId, "view");
    await recordConversationView(user.id, existing.id, existing.subject).catch(() => undefined);
    await prisma.conversation.update({ where: { id: existing.id }, data: { unread: false } });
    // Best effort: keep the mail server's read flag in step with the CRM.
    await markConversationSeenInMailbox(existing.id).catch(() => undefined);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.post("/conversations/:id/messages", async (c) => {
  try {
    const { user } = await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      include: {
        contact: { select: { id: true, firstName: true, lastName: true, email: true, companyId: true } },
        mailbox: { select: { id: true, email: true, enabled: true } },
      },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const kind = enumValue(body.kind ?? "email", ["email", "comment"] as const, "Message type");
    if (conversation.mailboxId) {
      await requireMailboxAccess(user, conversation.mailboxId, kind === "email" ? "reply" : "view");
    }
    const text = requiredString(body.body, "Message", 10000);

    if (kind === "email" && conversation.mailbox?.enabled) {
      const idempotencyKey = c.req.header("Idempotency-Key")?.trim().slice(0, 120);
      const lastInbound = await prisma.message.findFirst({
        where: { conversationId: conversation.id, direction: "inbound", externalId: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { externalId: true },
      });
      const subject = /^re:/i.test(conversation.subject) ? conversation.subject : `Re: ${conversation.subject}`;
      const ccEmails = emailList(body.ccEmails ?? body.cc, "CC").filter(
        (entry) => entry !== conversation.contact.email.toLowerCase(),
      );
      const bccEmails = emailList(body.bccEmails ?? body.bcc, "BCC").filter(
        (entry) => entry !== conversation.contact.email.toLowerCase() && !ccEmails.includes(entry),
      );
      const queued = await queueEmail({
        toEmail: conversation.contact.email,
        ccEmails,
        bccEmails,
        subject: subject.slice(0, 300),
        body: text,
        htmlBody: body.htmlBody ? String(body.htmlBody).slice(0, 100_000) : null,
        fromEmail: body.fromEmail ? String(body.fromEmail) : null,
        attachmentIds: Array.isArray(body.attachmentIds)
          ? body.attachmentIds.map((id: unknown) => String(id)).slice(0, 10)
          : [],
        kind: "reply",
        conversationId: conversation.id,
        mailboxId: conversation.mailbox.id,
        contactId: conversation.contact.id,
        inReplyTo: lastInbound?.externalId ?? null,
        references: lastInbound?.externalId ?? null,
        createdById: user.id,
        dedupeKey: idempotencyKey ? `conversation-reply:${conversation.id}:${user.id}:${idempotencyKey}` : null,
      });
      if (queued.status === "failed" || queued.status === "blocked") {
        return jsonError(c, 400, queued.blockedReason ?? queued.error ?? "The email could not be delivered. Check the mailbox configuration.");
      }
      await audit(
        user.id,
        queued.status === "sent" ? "conversation.replied" : "conversation.reply_queued",
        "conversation",
        conversation.id,
        queued.status === "sent" ? `Replied to ${conversation.subject}` : `Queued a reply to ${conversation.subject}`,
      );
      return c.json({ email: queued, queued: queued.status !== "sent" }, 201);
    }

    const loggedCc = emailList(body.ccEmails ?? body.cc, "CC").filter(
      (entry) => entry !== conversation.contact.email.toLowerCase(),
    );
    const loggedBcc = emailList(body.bccEmails ?? body.bcc, "BCC").filter(
      (entry) => entry !== conversation.contact.email.toLowerCase() && !loggedCc.includes(entry),
    );
    const message = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: "outbound",
        kind,
        body: text,
        authorName: user.name,
        authorId: user.id,
        toEmail: kind === "email" ? conversation.contact.email : null,
        ccEmails: kind === "email" && loggedCc.length ? JSON.stringify(loggedCc) : null,
        bccEmails: kind === "email" && loggedBcc.length ? JSON.stringify(loggedBcc) : null,
      },
    });
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: new Date(),
        unread: false,
        status: "open",
        userModified: true,
      },
    });
    if (kind !== "comment") {
      // A reply logged without an enabled mailbox still stops the response clock.
      await recordFirstResponse(conversation.id).catch(() => undefined);
    }

    // Internal comments and replies without an enabled mailbox stay on the timeline only.
    const associations: { recordType: "contact" | "company"; recordId: string }[] = [
      { recordType: "contact", recordId: conversation.contactId },
    ];
    if (conversation.contact.companyId) {
      associations.push({ recordType: "company", recordId: conversation.contact.companyId });
    }
    await createActivity({
      type: kind === "comment" ? "note" : "email",
      title: kind === "comment" ? "Internal comment" : `Reply: ${conversation.subject}`,
      subject: kind === "comment" ? null : conversation.subject,
      body: text,
      direction: "outbound",
      ownerId: user.id,
      meta: { conversationId: conversation.id, channel: conversation.channel, delivery: "logged-only", internal: kind === "comment" },
      associations,
    });
    await audit(user.id, "conversation.replied", "conversation", conversation.id, `Replied to ${conversation.subject}`);
    return c.json({ message }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/** Merges a duplicate thread into another conversation in the same mailbox. */
conversations.post("/conversations/:id/merge", async (c) => {
  try {
    const { user } = await requireUser(c);
    const source = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, subject: true, mailboxId: true, legalHold: true, _count: { select: { messages: true } } },
    });
    if (!source) return jsonError(c, 404, "That conversation could not be found.");
    if (source.mailboxId) await requireMailboxAccess(user, source.mailboxId, "manage");
    const body = await c.req.json().catch(() => ({}));
    const targetId = String(body.targetId ?? "");
    if (!targetId || targetId === source.id) return jsonError(c, 400, "Choose another conversation to merge into.");
    const target = await prisma.conversation.findUnique({
      where: { id: targetId },
      select: { id: true, subject: true, mailboxId: true, legalHold: true },
    });
    if (!target) return jsonError(c, 404, "That conversation could not be found.");
    if (target.mailboxId !== source.mailboxId) {
      return jsonError(c, 400, "Conversations in different mailboxes cannot be merged.");
    }
    if (target.mailboxId) await requireMailboxAccess(user, target.mailboxId, "manage");
    if (target.legalHold || source.legalHold) {
      return jsonError(c, 409, "Conversations under legal hold cannot be merged.");
    }

    await prisma.$transaction(async (tx) => {
      await tx.message.updateMany({ where: { conversationId: source.id }, data: { conversationId: target.id } });
      // Outbox rows are linked by id, not by relation, so a merge must move them
      // or replies would point at a conversation that no longer exists.
      await tx.emailOutbox.updateMany({
        where: { conversationId: source.id },
        data: { conversationId: target.id },
      });
      const latest = await tx.message.findFirst({
        where: { conversationId: target.id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      const unread = await tx.message.count({
        where: { conversationId: target.id, direction: "inbound", seenAt: null },
      });
      await tx.conversation.update({
        where: { id: target.id },
        data: {
          lastMessageAt: latest?.createdAt ?? new Date(),
          unread: unread > 0,
          legalHold: target.legalHold || source.legalHold,
        },
      });
      await tx.conversation.delete({ where: { id: source.id } });
    });
    await audit(
      user.id,
      "conversation.merged",
      "conversation",
      target.id,
      `Merged “${source.subject}” into “${target.subject}”`,
      { sourceId: source.id, messages: source._count.messages },
    );
    return c.json({ ok: true, conversationId: target.id, mergedMessages: source._count.messages });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/** Downloads a conversation as an .eml transcript with its audit trail entry. */
conversations.get("/conversations/:id/export", async (c) => {
  try {
    const { user } = await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      include: {
        contact: { select: { firstName: true, lastName: true, email: true } },
        mailbox: { select: { email: true } },
        messages: {
          orderBy: { createdAt: "asc" },
          include: { attachments: { select: { filename: true, contentType: true, size: true } } },
        },
      },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    if (conversation.mailboxId) await requireMailboxAccess(user, conversation.mailboxId, "view");

    const latest = conversation.messages[conversation.messages.length - 1];
    const clean = (value: string) => value.replace(/[\r\n]+/g, " ");
    const headers = [
      `From: ${clean(latest?.fromEmail ?? conversation.mailbox?.email ?? "unknown")}`,
      `To: ${clean(latest?.toEmail ?? conversation.contact.email)}`,
      `Subject: ${clean(conversation.subject)}`,
      `Date: ${(latest ? new Date(latest.createdAt) : new Date()).toUTCString()}`,
      `X-Moonlight-Conversation: ${conversation.id}`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="utf-8"',
    ].join("\r\n");
    const transcript = conversation.messages
      .map((message) => {
        const when = new Date(message.createdAt).toISOString();
        const attachments = message.attachments.length
          ? `\nAttachments: ${message.attachments.map((file) => `${file.filename} (${file.size} bytes)`).join(", ")}`
          : "";
        return `--- ${when} ${message.direction} ${message.authorName} ---\n${message.body}${attachments}`;
      })
      .join("\n\n");
    const body = `${headers}\r\n\r\n${transcript}\r\n`;
    await audit(user.id, "conversation.exported", "conversation", conversation.id, `Exported ${conversation.subject}`);
    return new Response(body, {
      headers: {
        "Content-Type": "message/rfc822; charset=utf-8",
        "Content-Disposition": `attachment; filename="conversation-${conversation.id}.eml"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default conversations;
