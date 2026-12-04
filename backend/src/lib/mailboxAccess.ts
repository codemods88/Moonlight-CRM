import type { User as DbUser } from "@prisma/client";
import { prisma } from "./prisma";
import { HttpError } from "./http";

export const MAILBOX_ACCESS_LEVELS = ["view", "reply", "manage"] as const;
export type MailboxAccessLevel = (typeof MAILBOX_ACCESS_LEVELS)[number];

const RANK: Record<MailboxAccessLevel, number> = { view: 1, reply: 2, manage: 3 };

export type MailboxActor = Pick<DbUser, "id" | "role">;

export function normalizeMailboxAccessLevel(value: unknown): MailboxAccessLevel {
  const level = String(value ?? "");
  if (!MAILBOX_ACCESS_LEVELS.includes(level as MailboxAccessLevel)) {
    throw new HttpError(400, "Choose view, reply or manage mailbox access.");
  }
  return level as MailboxAccessLevel;
}

export function isMailboxSuperAdmin(actor: MailboxActor): boolean {
  return actor.role === "super_admin";
}

/** Super Admins manage every mailbox; everyone else needs an explicit grant. */
export async function mailboxAccessLevel(actor: MailboxActor, mailboxId: string): Promise<MailboxAccessLevel | null> {
  if (isMailboxSuperAdmin(actor)) return "manage";
  const row = await prisma.mailboxAccess.findFirst({
    where: { mailboxId, userId: actor.id },
    select: { accessLevel: true },
  });
  if (!row || !MAILBOX_ACCESS_LEVELS.includes(row.accessLevel as MailboxAccessLevel)) return null;
  return row.accessLevel as MailboxAccessLevel;
}

export async function hasMailboxAccess(
  actor: MailboxActor,
  mailboxId: string,
  minimum: MailboxAccessLevel = "view",
): Promise<boolean> {
  const level = await mailboxAccessLevel(actor, mailboxId);
  return Boolean(level && RANK[level] >= RANK[minimum]);
}

export async function requireMailboxAccess(
  actor: MailboxActor,
  mailboxId: string,
  minimum: MailboxAccessLevel = "view",
): Promise<MailboxAccessLevel> {
  const level = await mailboxAccessLevel(actor, mailboxId);
  if (!level) throw new HttpError(404, "That mailbox could not be found.");
  if (RANK[level] < RANK[minimum]) {
    throw new HttpError(403, `You need ${minimum} access to this mailbox.`);
  }
  return level;
}

/** Null means unrestricted (Super Admin); otherwise only these mailbox ids are visible. */
export async function accessibleMailboxIds(actor: MailboxActor): Promise<string[] | null> {
  if (isMailboxSuperAdmin(actor)) return null;
  const rows = await prisma.mailboxAccess.findMany({
    where: { userId: actor.id },
    select: { mailboxId: true },
  });
  return rows.map((row) => row.mailboxId);
}

/** Null means unrestricted (Super Admin); otherwise only mailboxes at or above the level. */
export async function mailboxIdsForLevel(
  actor: MailboxActor,
  minimum: MailboxAccessLevel,
): Promise<string[] | null> {
  if (isMailboxSuperAdmin(actor)) return null;
  const levels = MAILBOX_ACCESS_LEVELS.filter((level) => RANK[level] >= RANK[minimum]);
  const rows = await prisma.mailboxAccess.findMany({
    where: { userId: actor.id, accessLevel: { in: levels } },
    select: { mailboxId: true },
  });
  return rows.map((row) => row.mailboxId);
}

export async function listAccessibleMailboxes(actor: MailboxActor) {
  if (isMailboxSuperAdmin(actor)) {
    return prisma.mailbox.findMany({
      where: { enabled: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true, name: true, email: true, isDefault: true },
    });
  }
  const ids = await accessibleMailboxIds(actor);
  if (!ids?.length) return [];
  const rows = await prisma.mailbox.findMany({
    where: { id: { in: ids }, enabled: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    select: { id: true, name: true, email: true, isDefault: true },
  });
  const levels = await prisma.mailboxAccess.findMany({
    where: { userId: actor.id, mailboxId: { in: rows.map((row) => row.id) } },
    select: { mailboxId: true, accessLevel: true },
  });
  const byMailbox = new Map(levels.map((row) => [row.mailboxId, row.accessLevel as MailboxAccessLevel]));
  return rows.map((row) => ({ ...row, accessLevel: byMailbox.get(row.id) ?? "view" }));
}

/**
 * Picks a mailbox the user can actually send from. This is used by manual
 * outbox sends and sequence delivery so a restricted default mailbox cannot be
 * used indirectly.
 */
export async function resolveSendableMailbox(actor: MailboxActor, requestedId?: string | null) {
  if (requestedId) {
    await requireMailboxAccess(actor, requestedId, "reply");
    const requested = await prisma.mailbox.findFirst({
      where: { id: requestedId, enabled: true },
      select: { id: true, email: true, isDefault: true },
    });
    if (!requested) throw new HttpError(404, "That mailbox could not be found.");
    return requested;
  }
  if (isMailboxSuperAdmin(actor)) {
    return (
      (await prisma.mailbox.findFirst({
        where: { enabled: true, isDefault: true },
        select: { id: true, email: true, isDefault: true },
      })) ??
      (await prisma.mailbox.findFirst({
        where: { enabled: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, email: true, isDefault: true },
      }))
    );
  }
  const ids = await mailboxIdsForLevel(actor, "reply");
  if (!ids?.length) return null;
  return (
    (await prisma.mailbox.findFirst({
      where: { id: { in: ids }, enabled: true, isDefault: true },
      select: { id: true, email: true, isDefault: true },
    })) ??
    (await prisma.mailbox.findFirst({
      where: { id: { in: ids }, enabled: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, email: true, isDefault: true },
    }))
  );
}

/** Returns the highest access level for a mailbox, or null for no access. */
export async function mailboxAccessForConversation(
  actor: MailboxActor,
  mailboxId: string | null,
): Promise<MailboxAccessLevel | null> {
  if (!mailboxId) return "manage";
  return mailboxAccessLevel(actor, mailboxId);
}

export function canManageMailbox(level: MailboxAccessLevel | null): boolean {
  return level === "manage";
}

export function canReplyToMailbox(level: MailboxAccessLevel | null): boolean {
  return level === "reply" || level === "manage";
}
