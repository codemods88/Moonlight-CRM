import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { hasEntitlement } from "./entitlements";
import { publishWorkspaceEvent } from "../lib/events";
import { sendAlertWebhook } from "./observability";

const REPLY_LEVELS = ["reply", "manage"];

export type BusinessHours = { days: number[]; start: string; end: string };

function parseClock(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/** Returns null for unset/invalid schedules; callers then use wall-clock SLA. */
export function parseBusinessHours(value: string | null | undefined): BusinessHours | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { days?: unknown; start?: unknown; end?: unknown };
    const days = Array.isArray(parsed.days)
      ? [...new Set(parsed.days.map(Number))].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
      : [];
    const start = typeof parsed.start === "string" ? parseClock(parsed.start) : null;
    const end = typeof parsed.end === "string" ? parseClock(parsed.end) : null;
    if (!days.length || !start || !end) return null;
    const startMinutes = start.hour * 60 + start.minute;
    const endMinutes = end.hour * 60 + end.minute;
    if (endMinutes <= startMinutes) return null;
    return { days, start: parsed.start as string, end: parsed.end as string };
  } catch {
    return null;
  }
}

function zonedParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(values.weekday ?? "Sun");
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
    weekday: weekday < 0 ? 0 : weekday,
  };
}

function zonedOffsetMs(date: Date, timezone: string): number {
  const parts = zonedParts(date, timezone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - date.getTime();
}

function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): Date {
  const wallClock = Date.UTC(year, month - 1, day, hour, minute, 0);
  // Recompute from the same wall-clock base each pass so the offset is not
  // applied twice. Two passes cover most DST transitions without a library.
  let stamp = wallClock - zonedOffsetMs(new Date(wallClock), timezone);
  stamp = wallClock - zonedOffsetMs(new Date(stamp), timezone);
  return new Date(stamp);
}

function nextLocalDayStart(parts: ReturnType<typeof zonedParts>, schedule: BusinessHours, timezone: string): Date {
  const start = parseClock(schedule.start)!;
  return zonedToUtc(parts.year, parts.month, parts.day + 1, start.hour, start.minute, timezone);
}

/**
 * Adds business minutes in the mailbox timezone, skipping nights and closed
 * days. An unset/invalid schedule falls back to plain wall-clock minutes.
 */
export function addBusinessMinutes(
  start: Date,
  minutes: number,
  schedule: BusinessHours | null,
  timezone = "UTC",
): Date {
  if (!schedule || minutes <= 0) return new Date(start.getTime() + Math.max(0, minutes) * 60_000);
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(start);
  } catch {
    zone = "UTC";
  }
  const startClock = parseClock(schedule.start)!;
  const endClock = parseClock(schedule.end)!;
  let remaining = minutes;
  let cursor = new Date(start);
  for (let guard = 0; guard < 366; guard += 1) {
    let parts = zonedParts(cursor, zone);
    if (!schedule.days.includes(parts.weekday)) {
      cursor = nextLocalDayStart(parts, schedule, zone);
      continue;
    }
    const windowStart = zonedToUtc(parts.year, parts.month, parts.day, startClock.hour, startClock.minute, zone);
    const windowEnd = zonedToUtc(parts.year, parts.month, parts.day, endClock.hour, endClock.minute, zone);
    if (cursor < windowStart) cursor = windowStart;
    if (cursor >= windowEnd) {
      cursor = nextLocalDayStart(parts, schedule, zone);
      continue;
    }
    const available = (windowEnd.getTime() - cursor.getTime()) / 60_000;
    if (remaining <= available) return new Date(cursor.getTime() + remaining * 60_000);
    remaining -= available;
    parts = zonedParts(windowEnd, zone);
    cursor = nextLocalDayStart(parts, schedule, zone);
  }
  return new Date(start.getTime() + minutes * 60_000);
}

function slaDueDate(
  start: Date,
  minutes: number,
  mailbox: { businessHours?: string | null; timezone?: string | null },
): Date {
  return addBusinessMinutes(start, minutes, parseBusinessHours(mailbox.businessHours), mailbox.timezone ?? "UTC");
}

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
    businessHours?: string | null;
    timezone?: string | null;
  },
) {
  if (!(await hasEntitlement(mailbox.workspaceId, "mail.operations"))) return null;
  const now = new Date();
  const dueAt = mailbox.slaFirstResponseMinutes
    ? slaDueDate(now, mailbox.slaFirstResponseMinutes, mailbox)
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
    select: {
      firstResponseAt: true,
      mailbox: {
        select: { workspaceId: true, slaNextResponseMinutes: true, businessHours: true, timezone: true },
      },
    },
  });
  if (!conversation) return;
  const mailOperations = conversation.mailbox
    ? await hasEntitlement(conversation.mailbox.workspaceId, "mail.operations")
    : false;
  // Every agent reply restarts the next-response clock, not only the first one.
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      firstResponseAt: conversation.firstResponseAt ?? at,
      slaDueAt: mailOperations && conversation.mailbox?.slaNextResponseMinutes
        ? slaDueDate(at, conversation.mailbox.slaNextResponseMinutes, conversation.mailbox)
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
    if (!(await hasEntitlement(workspace.id, "mail.operations"))) continue;
    await runWithWorkspace(workspace.id, async () => {
      const due = await prisma.conversation.findMany({
        where: {
          status: "open",
          slaDueAt: { lt: now },
          mailboxId: { not: null },
          OR: [{ slaNotifiedAt: null }, { slaNotifiedAt: { lt: new Date(now.getTime() - 60_000) } }],
        },
        select: {
          id: true,
          subject: true,
          assigneeId: true,
          mailboxId: true,
          slaDueAt: true,
          slaNotifiedAt: true,
          slaBreachedAt: true,
          mailbox: { select: { name: true, slaNextResponseMinutes: true } },
        },
        take: 50,
      });
      for (const conversation of due) {
        const intervalMinutes = Math.max(1, conversation.mailbox?.slaNextResponseMinutes ?? 30);
        const intervalMs = intervalMinutes * 60_000;
        if (conversation.slaNotifiedAt && now.getTime() - conversation.slaNotifiedAt.getTime() < intervalMs) {
          continue;
        }
        // A late first sweep still sends the initial breach notice; escalation
        // numbering starts only after a prior notification exists.
        const windowIndex =
          conversation.slaNotifiedAt && conversation.slaDueAt
            ? Math.max(0, Math.floor((now.getTime() - conversation.slaDueAt.getTime()) / intervalMs))
            : 0;
        breached += 1;
        await prisma.conversation.update({
          where: { id: conversation.id },
          data: {
            slaBreachedAt: conversation.slaBreachedAt ?? now,
            slaNotifiedAt: now,
          },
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
        let notifyWebhook = false;
        for (const userId of recipients) {
          // The dedupe key is unique per notification row, so it must include
          // the recipient; otherwise only the first manager would get one.
          const dedupeKey =
            windowIndex > 0
              ? `sla-breach:${conversation.id}:${userId}:${windowIndex}`
              : `sla-breach:${conversation.id}:${userId}`;
          const existing = await prisma.notification.findUnique({
            where: { dedupeKey },
            select: { id: true },
          });
          const notification = await prisma.notification.upsert({
            where: { dedupeKey },
            create: {
              workspaceId: workspace.id,
              userId,
              type: "inbox_sla_breach",
              title:
                windowIndex > 0
                  ? `SLA still breached: ${conversation.subject}`
                  : `SLA breached: ${conversation.subject}`,
              body:
                windowIndex > 0
                  ? `${conversation.mailbox?.name ?? "Mailbox"} is still past its response target (escalation ${windowIndex}).`
                  : `${conversation.mailbox?.name ?? "Mailbox"} is past its response target.`,
              link: `/inbox?conversation=${conversation.id}`,
              mailboxId: conversation.mailboxId,
              dedupeKey,
            },
            update: {},
          });
          if (!existing) notifyWebhook = true;
          await publishWorkspaceEvent(
            workspace.id,
            "notification",
            { id: notification.id },
            { userId },
          );
        }
        if (notifyWebhook) {
          // Best effort; a slow webhook must not hold up the SLA sweep.
          void sendAlertWebhook({
            type: "inbox_sla_breach",
            workspaceId: workspace.id,
            mailboxId: conversation.mailboxId,
            title: `SLA breached: ${conversation.subject}`,
            body: `${conversation.mailbox?.name ?? "Mailbox"} is past its response target.`,
            link: `/inbox?conversation=${conversation.id}`,
            metadata: { conversationId: conversation.id, assigneeId: conversation.assigneeId },
            occurredAt: now,
          });
        }
      }
    });
  }
  return { breached };
}
