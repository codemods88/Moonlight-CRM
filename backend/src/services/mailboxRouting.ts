import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { publishWorkspaceEvent } from "../lib/events";

const REPLY_LEVELS = ["reply", "manage"];

/** Users who can actually answer mail in a mailbox, including team grants. */
export async function routingCandidates(mailbox: {
  id: string;
  workspaceId: string;
  routingTeamId: string | null;
}) {
  const now = new Date();
  const [direct, teams] = await Promise.all([
    prisma.mailboxAccess.findMany({
      where: {
        mailboxId: mailbox.id,
        accessLevel: { in: REPLY_LEVELS },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { userId: true },
    }),
    prisma.mailboxTeamAccess.findMany({
      where: {
        mailboxId: mailbox.id,
        accessLevel: { in: REPLY_LEVELS },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { teamId: true },
    }),
  ]);
  const directIds = new Set(direct.map((row) => row.userId));
  const teamIds = new Set(teams.map((row) => row.teamId));
  if (mailbox.routingTeamId) teamIds.add(mailbox.routingTeamId);
  if (!directIds.size && !teamIds.size) return [];
  return prisma.user.findMany({
    where: {
      workspaceId: mailbox.workspaceId,
      disabledAt: null,
      role: { not: "super_admin" },
      OR: [
        ...(directIds.size ? [{ id: { in: [...directIds] } }] : []),
        ...(teamIds.size ? [{ teamId: { in: [...teamIds] } }] : []),
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, teamId: true },
  });
}

/**
 * Applies the mailbox routing strategy to a freshly imported conversation.
 * Round-robin advances a per-mailbox cursor so consecutive messages rotate.
 */
export async function routeInboundConversation(
  conversationId: string,
  mailbox: {
    id: string;
    workspaceId: string;
    routingStrategy: string;
    routingTeamId: string | null;
    roundRobinCursor: number;
    slaFirstResponseMinutes: number | null;
  },
) {
  const now = new Date();
  const dueAt = mailbox.slaFirstResponseMinutes
    ? new Date(now.getTime() + mailbox.slaFirstResponseMinutes * 60_000)
    : null;

  let assigneeId: string | null = null;
  if (mailbox.routingStrategy !== "none") {
    const candidates = await routingCandidates(mailbox);
    if (mailbox.routingStrategy === "round_robin" && candidates.length) {
      const index = Math.abs(mailbox.roundRobinCursor) % candidates.length;
      assigneeId = candidates[index]?.id ?? null;
      await prisma.mailbox.update({
        where: { id: mailbox.id },
        data: { roundRobinCursor: { increment: 1 } },
      });
    } else if (mailbox.routingStrategy === "team") {
      assigneeId = candidates[0]?.id ?? null;
    }
  }
  // A response target applies even when routing is off or nobody is eligible.
  if (!assigneeId && !dueAt) return null;

  const conversation = await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      ...(assigneeId ? { assigneeId } : {}),
      slaDueAt: dueAt,
    },
    select: { id: true, subject: true, mailboxId: true },
  });
  if (!assigneeId) return null;

  const notification = await prisma.notification.upsert({
    where: { dedupeKey: `conversation-assigned:${conversation.id}:${assigneeId}` },
    create: {
      workspaceId: mailbox.workspaceId,
      userId: assigneeId,
      type: "conversation_assigned",
      title: `New conversation: ${conversation.subject}`,
      body: "This conversation was routed to you by the mailbox rules.",
      link: `/inbox?conversation=${conversation.id}`,
      mailboxId: mailbox.id,
      dedupeKey: `conversation-assigned:${conversation.id}:${assigneeId}`,
    },
    update: {},
  });
  await publishWorkspaceEvent(
    mailbox.workspaceId,
    "notification",
    { id: notification.id },
    { userId: assigneeId },
  );
  return assigneeId;
}

/** Clears the first-response clock when someone replies from the CRM. */
export async function recordFirstResponse(conversationId: string, at = new Date()) {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { firstResponseAt: true, mailbox: { select: { slaNextResponseMinutes: true } } },
  });
  if (!conversation) return;
  // Every agent reply restarts the next-response clock, not only the first one.
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      firstResponseAt: conversation.firstResponseAt ?? at,
      slaDueAt: conversation.mailbox?.slaNextResponseMinutes
        ? new Date(at.getTime() + conversation.mailbox.slaNextResponseMinutes * 60_000)
        : null,
      slaBreachedAt: null,
      slaNotifiedAt: null,
    },
  });
}

/**
 * Marks open conversations past their SLA and notifies the assignee and the
 * mailbox managers once. The notification is durable and deduped per breach.
 */
export async function runSlaMonitor(now = new Date()) {
  const workspaces = await prismaUnscoped.workspace.findMany({ select: { id: true } });
  let breached = 0;
  for (const workspace of workspaces) {
    await runWithWorkspace(workspace.id, async () => {
      const due = await prisma.conversation.findMany({
        where: {
          status: "open",
          slaDueAt: { lt: now },
          slaNotifiedAt: null,
          mailboxId: { not: null },
        },
        select: {
          id: true,
          subject: true,
          assigneeId: true,
          mailboxId: true,
          mailbox: { select: { name: true } },
        },
        take: 50,
      });
      for (const conversation of due) {
        breached += 1;
        await prisma.conversation.update({
          where: { id: conversation.id },
          data: { slaBreachedAt: now, slaNotifiedAt: now },
        });
        const managers = await prisma.mailboxAccess.findMany({
          where: {
            mailboxId: conversation.mailboxId ?? undefined,
            accessLevel: "manage",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { userId: true },
        });
        const recipients = new Set<string>(managers.map((row) => row.userId));
        if (conversation.assigneeId) recipients.add(conversation.assigneeId);
        for (const userId of recipients) {
          // The dedupe key is unique per notification row, so it must include
          // the recipient; otherwise only the first manager would get one.
          const dedupeKey = `sla-breach:${conversation.id}:${userId}`;
          const notification = await prisma.notification.upsert({
            where: { dedupeKey },
            create: {
              workspaceId: workspace.id,
              userId,
              type: "inbox_sla_breach",
              title: `SLA breached: ${conversation.subject}`,
              body: `${conversation.mailbox?.name ?? "Mailbox"} is past its response target.`,
              link: `/inbox?conversation=${conversation.id}`,
              mailboxId: conversation.mailboxId,
              dedupeKey,
            },
            update: {},
          });
          await publishWorkspaceEvent(
            workspace.id,
            "notification",
            { id: notification.id },
            { userId },
          );
        }
      }
    });
  }
  return { breached };
}
