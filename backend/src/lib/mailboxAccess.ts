import type { User as DbUser } from "@prisma/client";
import { prisma } from "./prisma";
import { HttpError } from "./http";

export const MAILBOX_ACCESS_LEVELS = ["view", "reply", "manage"] as const;
export type MailboxAccessLevel = (typeof MAILBOX_ACCESS_LEVELS)[number];

const RANK: Record<MailboxAccessLevel, number> = { view: 1, reply: 2, manage: 3 };

export type MailboxActor = Pick<DbUser, "id" | "role"> & { teamId?: string | null };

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

function highest(current: MailboxAccessLevel | undefined, next: string): MailboxAccessLevel | undefined {
  if (!MAILBOX_ACCESS_LEVELS.includes(next as MailboxAccessLevel)) return current;
  const level = next as MailboxAccessLevel;
  if (!current || RANK[level] > RANK[current]) return level;
  return current;
}

/**
 * Effective grants merge direct and team access, ignoring expired rows. A user
 * keeps the highest level either source gives them.
 */
export async function effectiveMailboxLevels(actor: MailboxActor): Promise<Map<string, MailboxAccessLevel>> {
  if (isMailboxSuperAdmin(actor)) return new Map();
  const now = new Date();
  const unexpired = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  const [direct, team] = await Promise.all([
    prisma.mailboxAccess.findMany({
      where: { userId: actor.id, ...unexpired },
      select: { mailboxId: true, accessLevel: true },
    }),
    actor.teamId
      ? prisma.mailboxTeamAccess.findMany({
          where: { teamId: actor.teamId, ...unexpired },
          select: { mailboxId: true, accessLevel: true },
        })
      : Promise.resolve([]),
  ]);
  const levels = new Map<string, MailboxAccessLevel>();
  for (const row of [...direct, ...team]) {
    const level = highest(levels.get(row.mailboxId), row.accessLevel);
    if (level) levels.set(row.mailboxId, level);
  }
  return levels;
}

/** Super Admins manage every mailbox; everyone else needs an effective grant. */
export async function mailboxAccessLevel(actor: MailboxActor, mailboxId: string): Promise<MailboxAccessLevel | null> {
  if (isMailboxSuperAdmin(actor)) return "manage";
  const levels = await effectiveMailboxLevels(actor);
  return levels.get(mailboxId) ?? null;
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
  return [...(await effectiveMailboxLevels(actor)).keys()];
}

/** Null means unrestricted (Super Admin); otherwise only mailboxes at or above the level. */
export async function mailboxIdsForLevel(
  actor: MailboxActor,
  minimum: MailboxAccessLevel,
): Promise<string[] | null> {
  if (isMailboxSuperAdmin(actor)) return null;
  const levels = await effectiveMailboxLevels(actor);
  return [...levels.entries()]
    .filter(([, level]) => RANK[level] >= RANK[minimum])
    .map(([mailboxId]) => mailboxId);
}

export async function listAccessibleMailboxes(actor: MailboxActor) {
  if (isMailboxSuperAdmin(actor)) {
    return prisma.mailbox.findMany({
      where: { enabled: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: { id: true, name: true, email: true, isDefault: true },
    });
  }
  const levels = await effectiveMailboxLevels(actor);
  if (!levels.size) return [];
  const rows = await prisma.mailbox.findMany({
    where: { id: { in: [...levels.keys()] }, enabled: true },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    select: { id: true, name: true, email: true, isDefault: true },
  });
  return rows.map((row) => ({ ...row, accessLevel: levels.get(row.id) ?? "view" }));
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

/**
 * Applies the workspace default when a mailbox is created. `none` keeps the
 * previous behaviour: only Super Admins see a new mailbox until access is set.
 */
export async function applyDefaultMailboxAccess(mailboxId: string, workspaceId: string): Promise<number> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { mailboxDefaultAccessLevel: true },
  });
  const level = workspace?.mailboxDefaultAccessLevel;
  if (!level || !(MAILBOX_ACCESS_LEVELS as readonly string[]).includes(level)) return 0;
  const users = await prisma.user.findMany({
    where: { workspaceId, disabledAt: null, role: { not: "super_admin" } },
    select: { id: true },
  });
  if (!users.length) return 0;
  await prisma.mailboxAccess.createMany({
    data: users.map((user) => ({
      workspaceId,
      mailboxId,
      userId: user.id,
      accessLevel: level,
    })),
  });
  return users.length;
}
