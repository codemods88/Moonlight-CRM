import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireWorkspace } from "../lib/http";
import { mailboxIdsForLevel, requireMailboxAccess } from "../lib/mailboxAccess";
import { audit } from "../services/recordWrite";
import { deleteAttachmentBytes } from "../services/attachmentStore";
import { entitlementGuard } from "../services/entitlements";

const quarantine = new Hono();

quarantine.use("/mailbox-quarantine", entitlementGuard("mail.operations"));
quarantine.use("/mailbox-quarantine/*", entitlementGuard("mail.operations"));

async function requireMessageManager(
  user: Awaited<ReturnType<typeof requireWorkspace>>["user"],
  mailboxId: string | null,
): Promise<void> {
  if (!mailboxId) {
    if (user.role !== "super_admin") {
      throw new HttpError(404, "That quarantined message could not be found.");
    }
    return;
  }
  await requireMailboxAccess(user, mailboxId, "manage");
}

const messageInclude = {
  attachments: {
    select: {
      id: true,
      filename: true,
      contentType: true,
      size: true,
      scanStatus: true,
      storageKey: true,
    },
    orderBy: { createdAt: "asc" as const },
  },
  conversation: {
    select: {
      id: true,
      subject: true,
      status: true,
      legalHold: true,
      mailboxId: true,
      lastMessageAt: true,
      lastInboundAt: true,
      contact: { select: { id: true, firstName: true, lastName: true, email: true } },
      mailbox: { select: { id: true, name: true, email: true } },
    },
  },
} satisfies Prisma.MessageInclude;

type QuarantineRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

function serialize(row: QuarantineRow) {
  return {
    id: row.id,
    subject: row.subject,
    body: row.body.slice(0, 2000),
    fromEmail: row.fromEmail,
    toEmail: row.toEmail,
    spamScore: row.spamScore,
    spamDetail: row.spamDetail,
    createdAt: row.createdAt,
    legalHold: row.legalHold,
    attachments: row.attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
      scanStatus: attachment.scanStatus,
    })),
    conversation: row.conversation,
  };
}

/**
 * Quarantine is separate from the shared inbox. A reviewer only sees messages
 * from mailboxes they can manage, and the mailbox predicate is part of the
 * database query so inaccessible rows cannot consume the page.
 */
quarantine.get("/mailbox-quarantine", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const requestedMailbox = c.req.query("mailboxId") || null;
    if (requestedMailbox) {
      await requireMailboxAccess(user, requestedMailbox, "manage");
    }
    const allowed = await mailboxIdsForLevel(user, "manage");
    const where: Prisma.MessageWhereInput = { spamStatus: "quarantined" };
    if (requestedMailbox) {
      where.conversation = { mailboxId: requestedMailbox };
    } else if (allowed !== null) {
      where.conversation = { mailboxId: { in: allowed } };
    }
    const rows = await prisma.message.findMany({
      where,
      include: messageInclude,
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return c.json({ messages: rows.map(serialize) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

quarantine.post("/mailbox-quarantine/:id/release", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const message = await prisma.message.findUnique({
      where: { id: c.req.param("id") },
      include: messageInclude,
    });
    if (!message || message.spamStatus !== "quarantined") {
      return jsonError(c, 404, "That quarantined message could not be found.");
    }
    await requireMessageManager(user, message.conversation.mailboxId);

    const conversation = message.conversation;
    const releasedAt = new Date(
      Math.max(conversation.lastMessageAt.getTime(), message.createdAt.getTime()),
    );
    const lastInboundAt = new Date(
      Math.max(conversation.lastInboundAt?.getTime() ?? 0, message.createdAt.getTime()),
    );
    const conversationUpdate: Prisma.ConversationUpdateInput = {
      // A released message is visible again, so it must bump the thread even
      // when it was quarantined inside an already-open conversation.
      unread: true,
      lastMessageAt: releasedAt,
      lastInboundAt,
      ...(conversation.status === "spam" ? { status: "open" } : {}),
    };

    await prisma.$transaction([
      prisma.message.update({
        where: { id: message.id },
        data: { spamStatus: "clean", spamDetail: null },
      }),
      prisma.conversation.update({ where: { id: conversation.id }, data: conversationUpdate }),
    ]);

    await audit(
      user.id,
      "mailbox.quarantine_released",
      "message",
      message.id,
      `Released quarantined message “${message.subject ?? "(No subject)"}” to the inbox`,
      { conversationId: conversation.id, mailboxId: conversation.mailboxId },
    );
    return c.json({ ok: true, messageId: message.id });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

quarantine.delete("/mailbox-quarantine/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const message = await prisma.message.findUnique({
      where: { id: c.req.param("id") },
      include: messageInclude,
    });
    if (!message || message.spamStatus !== "quarantined") {
      return jsonError(c, 404, "That quarantined message could not be found.");
    }
    await requireMessageManager(user, message.conversation.mailboxId);

    if (message.legalHold || message.conversation.legalHold) {
      return jsonError(
        c,
        409,
        "This message is under legal hold. Remove the hold before deleting it.",
      );
    }

    let conversationDeleted = false;
    await prisma.$transaction(async (tx) => {
      await tx.message.delete({ where: { id: message.id } });
      const remaining = await tx.message.count({
        where: { conversationId: message.conversation.id },
      });
      if (message.conversation.status === "spam" && remaining === 0) {
        await tx.conversation.delete({ where: { id: message.conversation.id } });
        conversationDeleted = true;
      }
    });

    for (const attachment of message.attachments) {
      // The database row is gone; remove an external blob if this instance uses one.
      await deleteAttachmentBytes(attachment.storageKey);
    }

    await audit(
      user.id,
      "mailbox.quarantine_deleted",
      "message",
      message.id,
      `Deleted quarantined message “${message.subject ?? "(No subject)"}”`,
      {
        conversationId: message.conversation.id,
        mailboxId: message.conversation.mailboxId,
        conversationDeleted,
      },
    );
    return c.json({ ok: true, conversationDeleted });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default quarantine;
