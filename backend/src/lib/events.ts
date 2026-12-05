import crypto from "node:crypto";
import { prismaUnscoped } from "./prisma";

type Subscriber = {
  workspaceId: string;
  userId: string;
  role: string;
  send: (event: string, data: unknown) => void;
  close: () => void;
};

const subscribers = new Set<Subscriber>();

export type WorkspaceEventTarget = {
  /** Deliver only to this user, used for user-specific notifications. */
  userId?: string;
  /** Deliver only to users with access to this mailbox. */
  mailboxId?: string | null;
};

export function subscribeWorkspace(
  workspaceId: string,
  send: Subscriber["send"],
  close: Subscriber["close"],
  identity: { userId: string; role: string },
) {
  const subscriber: Subscriber = { workspaceId, ...identity, send, close };
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

async function canSeeMailbox(subscriber: Subscriber, mailboxId: string) {
  if (subscriber.role === "super_admin") return true;
  const now = new Date();
  const [direct, team] = await Promise.all([
    prismaUnscoped.mailboxAccess.findFirst({
      where: {
        workspaceId: subscriber.workspaceId,
        userId: subscriber.userId,
        mailboxId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { id: true },
    }),
    prismaUnscoped.user.findUnique({
      where: { id: subscriber.userId },
      select: { teamId: true },
    }),
  ]);
  if (direct) return true;
  const teamId = team?.teamId;
  if (!teamId) return false;
  const teamGrant = await prismaUnscoped.mailboxTeamAccess.findFirst({
    where: {
      workspaceId: subscriber.workspaceId,
      teamId,
      mailboxId,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: { id: true },
  });
  return Boolean(teamGrant);
}

function deliverLocally(
  workspaceId: string,
  event: string,
  data: unknown,
  target: WorkspaceEventTarget,
) {
  return Promise.all(
    [...subscribers].map(async (subscriber) => {
      if (subscriber.workspaceId !== workspaceId) return;
      if (target.userId && subscriber.userId !== target.userId) return;
      if (target.mailboxId && !(await canSeeMailbox(subscriber, target.mailboxId))) return;
      try {
        subscriber.send(event, data);
      } catch {
        subscribers.delete(subscriber);
      }
    }),
  );
}

/**
 * Publishes an ephemeral event to every replica. The row is a fan-out record
 * for other processes; subscribers on this process are notified immediately.
 * Mailbox events are re-checked against current access at delivery time.
 */
/**
 * Rows this process published are delivered immediately below. The poller must
 * skip them or every local subscriber would receive each event twice.
 */
const locallyPublished = new Map<string, number>();
const LOCAL_PUBLISH_TTL_MS = 60_000;

function rememberLocalPublish(id: string | undefined) {
  if (!id) return;
  const now = Date.now();
  locallyPublished.set(id, now);
  if (locallyPublished.size > 500) {
    for (const [key, at] of locallyPublished) {
      if (now - at > LOCAL_PUBLISH_TTL_MS) locallyPublished.delete(key);
    }
  }
}

export async function publishWorkspaceEvent(
  workspaceId: string,
  event: string,
  data: unknown = {},
  target: WorkspaceEventTarget = {},
) {
  // The id is reserved locally before the insert so the poller cannot deliver
  // this row between the write and the immediate local delivery below.
  const id = crypto.randomUUID();
  rememberLocalPublish(id);
  const row = await prismaUnscoped.realtimeEvent
    .create({
      data: {
        id,
        workspaceId,
        event,
        payload: JSON.stringify(data),
        targetUserId: target.userId ?? null,
        mailboxId: target.mailboxId ?? null,
      },
      select: { id: true },
    })
    .catch(() => null);
  if (!row) locallyPublished.delete(id);
  // Real-time delivery is best effort; it must never fail the write it reports.
  await deliverLocally(workspaceId, event, data, target).catch(() => undefined);
}

let fanoutCursor: Date | null = null;

/** Delivers events written by other replicas to this process's subscribers. */
export async function pollRealtimeEvents(now = new Date()): Promise<number> {
  if (!fanoutCursor) {
    fanoutCursor = new Date(now.getTime() - 5_000);
  }
  const rows = await prismaUnscoped.realtimeEvent.findMany({
    where: { createdAt: { gte: fanoutCursor } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  if (!rows.length) return 0;
  fanoutCursor = new Date(Math.max(fanoutCursor.getTime(), rows[rows.length - 1].createdAt.getTime()));
  for (const row of rows) {
    if (locallyPublished.delete(row.id)) continue;
    try {
      await deliverLocally(row.workspaceId, row.event, JSON.parse(row.payload), {
        userId: row.targetUserId ?? undefined,
        mailboxId: row.mailboxId ?? undefined,
      });
    } catch {
      // A malformed fan-out row must not stop the rest of the batch.
    }
  }
  return rows.length;
}

let fanoutTimer: ReturnType<typeof setInterval> | null = null;

export function startRealtimeFanout() {
  if (fanoutTimer) return () => undefined;
  let running = false;
  fanoutTimer = setInterval(() => {
    if (running) return;
    running = true;
    void pollRealtimeEvents()
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  }, 2_000);
  fanoutTimer.unref?.();
  return () => {
    if (fanoutTimer) clearInterval(fanoutTimer);
    fanoutTimer = null;
  };
}
