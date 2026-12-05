import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { publishWorkspaceEvent } from "../lib/events";
import { getWorkspaceBehavior } from "../lib/workspaceBehavior";
import { accessibleMailboxIds } from "../lib/mailboxAccess";

const notifications = new Hono();

notifications.get("/notifications", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const now = new Date();
    const overdueTasks = behavior.notifyTaskDue
      ? await prisma.task.findMany({
          where: { assigneeId: user.id, status: "open", dueDate: { lt: now } },
          include: { contact: { select: { id: true, firstName: true, lastName: true } } },
          orderBy: { dueDate: "asc" },
          take: 20,
        })
      : [];

    // Lazily materialize one durable reminder per overdue task. Seed data may
    // already contain a reminder for a task, so those are left untouched. New
    // reminders carry a unique dedupeKey: repeated polls and restarts upsert
    // the same row, and an empty update never flips a read reminder to unread.
    if (behavior.notifyTaskDue) {
      const existing = await prisma.notification.findMany({
        where: { userId: user.id, type: "task_overdue" },
        select: { link: true },
      });
      const alreadyReminded = new Set(
        existing.map((row) => row.link).filter((link): link is string => Boolean(link)),
      );
      await Promise.all(
        overdueTasks.map((task) => {
          const link = `/tasks?task=${task.id}`;
          if (alreadyReminded.has(link)) return Promise.resolve();
          return prisma.notification.upsert({
            where: { dedupeKey: `overdue:${task.id}` },
            create: {
              userId: user.id,
              type: "task_overdue",
              title: `Overdue task: ${task.title}`,
              body: task.contact ? `${task.contact.firstName} ${task.contact.lastName}` : task.title,
              link,
              dedupeKey: `overdue:${task.id}`,
            },
            update: {},
          }).then(async (notification) => {
            if (user.workspaceId) {
              await publishWorkspaceEvent(
                user.workspaceId,
                "notification",
                { id: notification.id },
                { userId: user.id },
              );
            }
            return notification;
          });
        }),
      );
    }

    const mailboxIds = await accessibleMailboxIds(user);
    const muted = await prisma.mailboxAccess.findMany({
      where: { userId: user.id, muteNotifications: true },
      select: { mailboxId: true },
    });
    const mutedIds = muted.map((row) => row.mailboxId);
    const mailboxWhere = mailboxIds
      ? {
          AND: [
            { OR: [{ mailboxId: null }, { mailboxId: { in: mailboxIds } }] },
            ...(mutedIds.length ? [{ mailboxId: { notIn: mutedIds } }] : []),
          ],
        }
      : mutedIds.length
        ? { mailboxId: { notIn: mutedIds } }
        : {};
    const visibleWhere = behavior.notifyTaskDue
      ? { userId: user.id, ...mailboxWhere }
      : { userId: user.id, type: { not: "task_overdue" }, ...mailboxWhere };
    const [unread, rows] = await Promise.all([
      prisma.notification.count({ where: { ...visibleWhere, read: false } }),
      prisma.notification.findMany({
        where: visibleWhere,
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    return c.json({
      unread,
      overdueCount: overdueTasks.length,
      overdueTasks: overdueTasks.map((task) => ({
        id: task.id,
        title: task.title,
        dueDate: task.dueDate,
        contact: task.contact ? `${task.contact.firstName} ${task.contact.lastName}` : null,
        contactId: task.contact?.id ?? null,
        href: task.contact ? `/contacts/${task.contact.id}` : "/tasks",
      })),
      notifications: rows,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

notifications.post("/notifications/read", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const mailboxIds = await accessibleMailboxIds(user);
    const muted = await prisma.mailboxAccess.findMany({
      where: { userId: user.id, muteNotifications: true },
      select: { mailboxId: true },
    });
    const mutedIds = muted.map((row) => row.mailboxId);
    const mailboxWhere = mailboxIds
      ? {
          AND: [
            { OR: [{ mailboxId: null }, { mailboxId: { in: mailboxIds } }] },
            ...(mutedIds.length ? [{ mailboxId: { notIn: mutedIds } }] : []),
          ],
        }
      : mutedIds.length
        ? { mailboxId: { notIn: mutedIds } }
        : {};
    if (body.id) {
      const existing = await prisma.notification.findFirst({
        where: { id: String(body.id), userId: user.id, ...mailboxWhere },
      });
      if (!existing) return jsonError(c, 404, "That notification no longer exists.");
      await prisma.notification.update({ where: { id: existing.id }, data: { read: true } });
      return c.json({ ok: true });
    }
    await prisma.notification.updateMany({
      where: { userId: user.id, read: false, ...mailboxWhere },
      data: { read: true },
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default notifications;
