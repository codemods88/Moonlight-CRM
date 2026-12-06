import crypto from "node:crypto";
import { prismaUnscoped } from "../lib/prisma";

const TOKEN_PREFIX = "mcal_";
const MAX_EVENTS = 500;

export type CalendarFeedView = {
  id: string;
  name: string;
  tokenPrefix: string;
  lastAccessedAt: Date | null;
  createdAt: Date;
};

export function hashCalendarToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function getCalendarFeed(workspaceId: string): Promise<CalendarFeedView | null> {
  const row = await prismaUnscoped.calendarFeed.findFirst({
    where: { workspaceId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, tokenPrefix: true, lastAccessedAt: true, createdAt: true },
  });
  return row;
}

/**
 * Creates a new subscription token and revokes the previous one. The plaintext
 * token is returned once; only its hash is stored.
 */
export async function issueCalendarFeed(options: {
  workspaceId: string;
  actorId: string;
  name?: string;
}): Promise<{ feed: CalendarFeedView; token: string }> {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(24).toString("base64url")}`;
  await prismaUnscoped.calendarFeed.updateMany({
    where: { workspaceId: options.workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const row = await prismaUnscoped.calendarFeed.create({
    data: {
      workspaceId: options.workspaceId,
      name: options.name?.trim() || "Moonlight CRM",
      tokenHash: hashCalendarToken(token),
      tokenPrefix: token.slice(0, 12),
      createdById: options.actorId,
    },
    select: { id: true, name: true, tokenPrefix: true, lastAccessedAt: true, createdAt: true },
  });
  return { feed: row, token };
}

export async function revokeCalendarFeeds(workspaceId: string): Promise<number> {
  const result = await prismaUnscoped.calendarFeed.updateMany({
    where: { workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return result.count;
}

export async function resolveCalendarFeed(token: string) {
  if (!token.startsWith(TOKEN_PREFIX) || token.length < 24) return null;
  const feed = await prismaUnscoped.calendarFeed.findUnique({
    where: { tokenHash: hashCalendarToken(token) },
  });
  if (!feed || feed.revokedAt) return null;
  await prismaUnscoped.calendarFeed
    .update({ where: { id: feed.id }, data: { lastAccessedAt: new Date() } })
    .catch(() => undefined);
  return feed;
}

function icsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function trim(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function dateOnly(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}${month}${day}`;
}

function nextDate(date: Date): string {
  return dateOnly(new Date(date.getTime() + 24 * 60 * 60_000));
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * A read-only iCalendar feed of open tasks and active deals. It lets a customer
 * subscribe from Google Calendar, Outlook or Apple Calendar without OAuth.
 */
export async function renderCalendarFeed(feed: {
  workspaceId: string;
  name: string;
}): Promise<string> {
  const now = new Date();
  const [workspace, tasks, deals] = await Promise.all([
    prismaUnscoped.workspace.findUnique({
      where: { id: feed.workspaceId },
      select: { name: true },
    }),
    prismaUnscoped.task.findMany({
      where: {
        workspaceId: feed.workspaceId,
        completedAt: null,
        dueDate: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60_000) },
      },
      orderBy: { dueDate: "asc" },
      take: MAX_EVENTS,
      select: {
        id: true,
        title: true,
        dueDate: true,
        status: true,
        priority: true,
        assignee: { select: { name: true } },
      },
    }),
    prismaUnscoped.deal.findMany({
      where: {
        workspaceId: feed.workspaceId,
        deletedAt: null,
        closeDate: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60_000) },
      },
      orderBy: { closeDate: "asc" },
      take: MAX_EVENTS,
      select: {
        id: true,
        name: true,
        amount: true,
        closeDate: true,
        stage: { select: { name: true } },
      },
    }),
  ]);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Moonlight CRM//Calendar Feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(trim(workspace?.name ?? feed.name, 80))}`,
    "X-WR-TIMEZONE:UTC",
  ];

  for (const task of tasks) {
    const description = [
      `Status: ${task.status}`,
      `Priority: ${task.priority}`,
      task.assignee ? `Assigned to: ${task.assignee.name}` : null,
    ]
      .filter(Boolean)
      .join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:task-${task.id}@moonlight-crm`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${dateOnly(task.dueDate)}`,
      `DTEND;VALUE=DATE:${nextDate(task.dueDate)}`,
      `SUMMARY:${icsEscape(trim(task.title, 120))}`,
      `DESCRIPTION:${icsEscape(trim(description, 400))}`,
      "CATEGORIES:Task",
      "STATUS:CONFIRMED",
      "END:VEVENT",
    );
  }

  for (const deal of deals) {
    const description = [`Stage: ${deal.stage.name}`, `Amount: ${deal.amount}`].join("\n");
    lines.push(
      "BEGIN:VEVENT",
      `UID:deal-${deal.id}@moonlight-crm`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART;VALUE=DATE:${dateOnly(deal.closeDate)}`,
      `DTEND;VALUE=DATE:${nextDate(deal.closeDate)}`,
      `SUMMARY:${icsEscape(trim(`Deal close: ${deal.name}`, 120))}`,
      `DESCRIPTION:${icsEscape(trim(description, 400))}`,
      "CATEGORIES:Deal",
      "STATUS:CONFIRMED",
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}
