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
  const grant = await prismaUnscoped.mailboxAccess.findFirst({
    where: { workspaceId: subscriber.workspaceId, userId: subscriber.userId, mailboxId },
    select: { id: true },
  });
  return Boolean(grant);
}

/**
 * Publishes an ephemeral event to users connected to the same workspace.
 * Mailbox events are checked against current access, so revoking access takes
 * effect without waiting for the browser to reconnect.
 */
export async function publishWorkspaceEvent(
  workspaceId: string,
  event: string,
  data: unknown = {},
  target: WorkspaceEventTarget = {},
) {
  await Promise.all(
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
