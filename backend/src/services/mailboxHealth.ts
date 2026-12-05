import { prismaUnscoped } from "../lib/prisma";
import { publishWorkspaceEvent } from "../lib/events";
import { sendAlertWebhook } from "./observability";

const STALE_SYNC_MS = 2 * 60 * 60_000;

/**
 * Raises one durable notification per mailbox per day when sync has failed,
 * stalled, or retryable deliveries are piling up. Super Admins own mailbox
 * configuration, so they are the audience.
 */
export async function runMailboxHealthChecks(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const mailboxes = await prismaUnscoped.mailbox.findMany({
    where: { enabled: true },
    select: {
      id: true,
      workspaceId: true,
      name: true,
      email: true,
      lastSyncAt: true,
      lastSyncError: true,
      syncEnabled: true,
    },
  });
  let alerts = 0;
  for (const mailbox of mailboxes) {
    const retryable = await prismaUnscoped.emailOutbox.count({
      where: { mailboxId: mailbox.id, status: "failed", failureType: "retryable" },
    });
    const stale = mailbox.syncEnabled && (!mailbox.lastSyncAt || now.getTime() - mailbox.lastSyncAt.getTime() > STALE_SYNC_MS);
    const problems: string[] = [];
    if (mailbox.lastSyncError) problems.push(`sync error: ${mailbox.lastSyncError}`);
    if (stale) problems.push("inbound sync has not completed recently");
    if (retryable > 0) problems.push(`${retryable} retryable delivery failures`);
    if (!problems.length) continue;

    const admins = await prismaUnscoped.user.findMany({
      where: { workspaceId: mailbox.workspaceId, role: "super_admin", disabledAt: null },
      select: { id: true },
    });
    let notifyWebhook = false;
    for (const admin of admins) {
      alerts += 1;
      const dedupeKey = `mailbox-health:${mailbox.id}:${admin.id}:${day}`;
      const existing = await prismaUnscoped.notification.findUnique({
        where: { dedupeKey },
        select: { id: true },
      });
      const notification = await prismaUnscoped.notification.upsert({
        where: { dedupeKey },
        create: {
          workspaceId: mailbox.workspaceId,
          userId: admin.id,
          type: "mailbox_health",
          title: `Mailbox needs attention: ${mailbox.name}`,
          body: problems.join("; ").slice(0, 300),
          link: `/settings?tab=mailboxes&mailbox=${mailbox.id}`,
          mailboxId: mailbox.id,
          dedupeKey,
        },
        update: {},
      });
      if (!existing) notifyWebhook = true;
      await publishWorkspaceEvent(
        mailbox.workspaceId,
        "notification",
        { id: notification.id },
        { userId: admin.id },
      );
    }
    if (notifyWebhook) {
      // Best effort and off the health-loop critical path.
      void sendAlertWebhook({
        type: "mailbox_health",
        workspaceId: mailbox.workspaceId,
        mailboxId: mailbox.id,
        title: `Mailbox needs attention: ${mailbox.name}`,
        body: problems.join("; ").slice(0, 300),
        link: `/settings?tab=mailboxes&mailbox=${mailbox.id}`,
        metadata: { retryableFailures: retryable, staleSync: stale ? 1 : 0 },
        occurredAt: now,
      });
    }
  }
  return { alerts };
}
