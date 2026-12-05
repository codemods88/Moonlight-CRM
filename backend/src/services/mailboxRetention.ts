import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { deleteAttachmentBytes } from "./attachmentStore";

/**
 * Removes messages older than the workspace retention window. Conversations
 * and messages under legal hold are never deleted, and the count is recorded
 * so an operator can see what a policy run removed.
 */
export async function runMailboxRetention(now = new Date()) {
  const workspaces = await prismaUnscoped.workspace.findMany({
    where: { mailboxRetentionDays: { not: null } },
    select: { id: true, mailboxRetentionDays: true },
  });
  let removedMessages = 0;
  let removedAttachments = 0;
  for (const workspace of workspaces) {
    if (!workspace.mailboxRetentionDays) continue;
    const cutoff = new Date(now.getTime() - workspace.mailboxRetentionDays * 86_400_000);
    await runWithWorkspace(workspace.id, async () => {
      const messages = await prisma.message.findMany({
        where: {
          createdAt: { lt: cutoff },
          legalHold: false,
          conversation: { legalHold: false },
        },
        select: { id: true, attachments: { select: { id: true, storageKey: true } } },
        take: 500,
      });
      if (!messages.length) return;
      for (const message of messages) {
        for (const attachment of message.attachments) {
          // Offloaded files are content-addressed, so identical attachments can
          // share one file. Never unlink a file another row still points at.
          if (attachment.storageKey) {
            const shared = await prisma.mailboxAttachment.count({
              where: { storageKey: attachment.storageKey, id: { not: attachment.id } },
            });
            if (shared > 0) continue;
          }
          await deleteAttachmentBytes(attachment.storageKey).catch(() => undefined);
          removedAttachments += 1;
        }
      }
      const result = await prisma.message.deleteMany({
        where: { id: { in: messages.map((message) => message.id) } },
      });
      removedMessages += result.count;
      // Remove conversations that no longer have any messages so empty shells
      // do not linger in the inbox.
      const orphans = await prisma.conversation.findMany({
        where: { messages: { none: {} }, legalHold: false },
        select: { id: true },
        take: 200,
      });
      if (orphans.length) {
        await prisma.conversation.deleteMany({ where: { id: { in: orphans.map((row) => row.id) } } });
      }
      await prisma.auditLog.create({
        data: {
          workspaceId: workspace.id,
          actorId: null,
          action: "mailbox.retention_purged",
          entityType: "workspace",
          entityId: workspace.id,
          summary: `Retention removed ${result.count} messages older than ${workspace.mailboxRetentionDays} days`,
          metadata: JSON.stringify({ cutoff: cutoff.toISOString(), messages: result.count }),
        },
      }).catch(() => undefined);
    });
  }
  return { removedMessages, removedAttachments };
}

/** Housekeeping for the ephemeral fan-out table. */
export async function pruneRealtimeEvents(now = new Date()) {
  await prismaUnscoped.realtimeEvent.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } },
  });
}
