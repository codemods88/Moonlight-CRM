import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireSuperAdmin, requireWorkspace } from "../lib/http";
import { mailboxIdsForLevel, requireMailboxAccess } from "../lib/mailboxAccess";
import { audit } from "../services/recordWrite";
import { entitlementGuard } from "../services/entitlements";
import {
  deleteUnreferencedAttachmentBytes,
  inspectAttachment,
  readAttachmentBytes,
} from "../services/attachmentStore";

const attachments = new Hono();

attachments.use("/attachment-quarantine", entitlementGuard("mail.operations"));
attachments.use("/attachment-quarantine/*", entitlementGuard("mail.operations"));

type AttachmentKind = "message" | "outbox";

type QuarantinedAttachment = {
  id: string;
  kind: AttachmentKind;
  filename: string;
  contentType: string;
  size: number;
  scanStatus: string;
  scanDetail: string | null;
  quarantinedAt: Date | null;
  createdAt: Date;
  mailboxId: string | null;
  mailboxEmail: string | null;
  subject: string | null;
};

function parseKind(value: string): AttachmentKind {
  if (value === "message" || value === "outbox") return value;
  throw new HttpError(400, "Attachment type must be message or outbox.");
}

async function loadAttachment(kind: AttachmentKind, id: string) {
  if (kind === "message") {
    const row = await prisma.mailboxAttachment.findUnique({
      where: { id },
      include: {
        message: {
          select: {
            subject: true,
            conversation: { select: { mailbox: { select: { id: true, email: true } } } },
          },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      kind,
      filename: row.filename,
      contentType: row.contentType,
      size: row.size,
      content: row.content,
      storageKey: row.storageKey,
      scanStatus: row.scanStatus,
      scanDetail: row.scanDetail,
      quarantinedAt: row.quarantinedAt,
      createdAt: row.createdAt,
      mailboxId: row.message.conversation.mailbox?.id ?? null,
      mailboxEmail: row.message.conversation.mailbox?.email ?? null,
      subject: row.message.subject,
    };
  }
  const row = await prisma.emailOutboxAttachment.findUnique({
    where: { id },
    include: {
      outbox: {
        select: {
          subject: true,
          mailbox: { select: { id: true, email: true } },
        },
      },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    kind,
    filename: row.filename,
    contentType: row.contentType,
    size: row.size,
    content: row.content,
    storageKey: row.storageKey,
    scanStatus: row.scanStatus,
    scanDetail: row.scanDetail,
    quarantinedAt: null,
    createdAt: row.createdAt,
    mailboxId: row.outbox?.mailbox?.id ?? null,
    mailboxEmail: row.outbox?.mailbox?.email ?? null,
    subject: row.outbox?.subject ?? null,
  };
}

async function requireManager(c: Parameters<typeof requireWorkspace>[0], mailboxId: string | null) {
  if (!mailboxId) return requireSuperAdmin(c);
  const { user } = await requireWorkspace(c);
  await requireMailboxAccess(user, mailboxId, "manage");
  return { user };
}

/**
 * Quarantined attachments are never downloadable through this router. Reviewers
 * can only list metadata, rescan/release, or reject and delete the blob.
 */
attachments.get("/attachment-quarantine", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const requestedMailbox = c.req.query("mailboxId") || null;
    if (requestedMailbox) await requireMailboxAccess(user, requestedMailbox, "manage");
    const allowed = await mailboxIdsForLevel(user, "manage");

    const [messageRows, outboxRows] = await Promise.all([
      prisma.mailboxAttachment.findMany({
        where: { scanStatus: "quarantined" },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          message: {
            select: {
              subject: true,
              conversation: { select: { mailbox: { select: { id: true, email: true } } } },
            },
          },
        },
      }),
      prisma.emailOutboxAttachment.findMany({
        where: { scanStatus: "quarantined" },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          outbox: {
            select: {
              subject: true,
              mailbox: { select: { id: true, email: true } },
            },
          },
        },
      }),
    ]);

    const rows: QuarantinedAttachment[] = [
      ...messageRows.map((row) => ({
        id: row.id,
        kind: "message" as const,
        filename: row.filename,
        contentType: row.contentType,
        size: row.size,
        scanStatus: row.scanStatus,
        scanDetail: row.scanDetail,
        quarantinedAt: row.quarantinedAt,
        createdAt: row.createdAt,
        mailboxId: row.message.conversation.mailbox?.id ?? null,
        mailboxEmail: row.message.conversation.mailbox?.email ?? null,
        subject: row.message.subject,
      })),
      ...outboxRows.map((row) => ({
        id: row.id,
        kind: "outbox" as const,
        filename: row.filename,
        contentType: row.contentType,
        size: row.size,
        scanStatus: row.scanStatus,
        scanDetail: row.scanDetail,
        quarantinedAt: null,
        createdAt: row.createdAt,
        mailboxId: row.outbox?.mailbox?.id ?? null,
        mailboxEmail: row.outbox?.mailbox?.email ?? null,
        subject: row.outbox?.subject ?? null,
      })),
    ]
      .filter((row) => {
        if (requestedMailbox && row.mailboxId !== requestedMailbox) return false;
        if (!row.mailboxId) return allowed === null;
        return allowed === null || allowed.includes(row.mailboxId);
      })
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return c.json({ attachments: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

attachments.post("/attachment-quarantine/:kind/:id/release", async (c) => {
  try {
    const kind = parseKind(c.req.param("kind"));
    const attachment = await loadAttachment(kind, c.req.param("id"));
    if (!attachment) return jsonError(c, 404, "That quarantined attachment could not be found.");
    const { user } = await requireManager(c, attachment.mailboxId);
    if (attachment.scanStatus !== "quarantined") {
      return jsonError(c, 409, "That attachment is not quarantined.");
    }

    // A built-in policy quarantine cannot be cleared by a rescan that only
    // applies the same policy. Require an operator scanner for releases so a
    // quarantined file cannot be marked clean by an unconfigured instance.
    if (!process.env.ATTACHMENT_SCANNER_COMMAND?.trim()) {
      return jsonError(c, 409, "Configure an attachment scanner before releasing quarantined files.");
    }
    const bytes = await readAttachmentBytes(attachment);
    const scan = inspectAttachment(attachment.filename, attachment.contentType, bytes);
    if (scan.status !== "clean") {
      if (kind === "message") {
        await prisma.mailboxAttachment.update({
          where: { id: attachment.id },
          data: { scanStatus: "quarantined", scanDetail: scan.detail },
        });
      } else {
        await prisma.emailOutboxAttachment.update({
          where: { id: attachment.id },
          data: { scanStatus: "quarantined", scanDetail: scan.detail },
        });
      }
      return jsonError(c, 400, scan.detail ?? "The attachment did not pass the rescan.");
    }

    if (kind === "message") {
      await prisma.mailboxAttachment.update({
        where: { id: attachment.id },
        data: { scanStatus: "clean", scanDetail: null, quarantinedAt: null },
      });
    } else {
      await prisma.emailOutboxAttachment.update({
        where: { id: attachment.id },
        data: { scanStatus: "clean", scanDetail: null },
      });
    }
    await audit(
      user.id,
      "attachment.released",
      "attachment",
      attachment.id,
      `Released quarantined attachment ${attachment.filename}`,
      { kind, mailboxId: attachment.mailboxId },
    );
    return c.json({ ok: true, attachment: { id: attachment.id, kind, scanStatus: "clean" } });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

attachments.post("/attachment-quarantine/:kind/:id/reject", async (c) => {
  try {
    const kind = parseKind(c.req.param("kind"));
    const attachment = await loadAttachment(kind, c.req.param("id"));
    if (!attachment) return jsonError(c, 404, "That quarantined attachment could not be found.");
    const { user } = await requireManager(c, attachment.mailboxId);
    if (attachment.scanStatus !== "quarantined") {
      return jsonError(c, 409, "That attachment is not quarantined.");
    }

    if (kind === "message") {
      await prisma.mailboxAttachment.delete({ where: { id: attachment.id } });
    } else {
      await prisma.emailOutboxAttachment.delete({ where: { id: attachment.id } });
    }
    await deleteUnreferencedAttachmentBytes(attachment.storageKey).catch(() => undefined);
    await audit(
      user.id,
      "attachment.rejected",
      "attachment",
      attachment.id,
      `Deleted quarantined attachment ${attachment.filename}`,
      { kind, mailboxId: attachment.mailboxId },
    );
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default attachments;
