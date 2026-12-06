import type { Prisma } from "@prisma/client";
import { currentWorkspaceId, prismaUnscoped } from "../lib/prisma";
import { logger } from "../lib/logger";
import { enqueueJob, errorMessage } from "./jobs";

/** The public event catalog. Only events the CRM actually emits are listed. */
export const DOMAIN_EVENT_TYPES = [
  { type: "contact.created", label: "Contact created" },
  { type: "contact.updated", label: "Contact updated" },
  { type: "contact.deleted", label: "Contact deleted" },
  { type: "deal.created", label: "Deal created" },
  { type: "deal.stage_changed", label: "Deal stage changed" },
  { type: "task.completed", label: "Task completed" },
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number]["type"];

export const DOMAIN_EVENT_TYPE_KEYS = DOMAIN_EVENT_TYPES.map((event) => event.type);
const KNOWN_EVENT_TYPES = new Set<string>(DOMAIN_EVENT_TYPE_KEYS);

export function isDomainEventType(value: string): value is DomainEventType {
  return KNOWN_EVENT_TYPES.has(value);
}

export function domainEventLabel(type: string): string {
  return DOMAIN_EVENT_TYPES.find((event) => event.type === type)?.label ?? type;
}

export type PublishDomainEventInput = {
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload?: Record<string, unknown>;
  occurredAt?: Date;
};

/**
 * Records an event in the outbox and enqueues its idempotent fan-out job.
 * Pass the business write's transaction so both commit together: a crash or
 * failed insert can then never leave a saved record without its event. The
 * recovery sweep still repairs events whose job was lost after commit.
 */
export async function publishDomainEvent(
  input: PublishDomainEventInput,
  options: { tx?: Prisma.TransactionClient; workspaceId?: string } = {},
): Promise<string | null> {
  let workspaceId: string;
  try {
    workspaceId = options.workspaceId ?? currentWorkspaceId();
  } catch {
    logger.warn("automation.event_without_workspace", { type: input.type });
    return null;
  }
  const db = options.tx ?? prismaUnscoped;
  const event = await db.domainEvent.create({
    data: {
      workspaceId,
      type: input.type,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload: JSON.stringify(input.payload ?? {}),
      occurredAt: input.occurredAt ?? new Date(),
    },
    select: { id: true },
  });
  await enqueueEventFanout(event.id, workspaceId, options.tx);
  return event.id;
}

export async function enqueueEventFanout(
  eventId: string,
  workspaceId: string,
  client?: Prisma.TransactionClient,
): Promise<void> {
  await enqueueJob({
    workspaceId,
    type: "webhook.fanout",
    payload: { eventId },
    idempotencyKey: `event:${eventId}`,
    maxAttempts: 5,
  }, client);
}

/**
 * Re-enqueues fan-out for events that were recorded but never dispatched, for
 * example because the process stopped between the insert and the enqueue.
 */
export async function recoverUnpublishedEvents(now = new Date(), limit = 25): Promise<number> {
  const rows = await prismaUnscoped.domainEvent.findMany({
    where: { publishedAt: null, createdAt: { lte: new Date(now.getTime() - 15_000) } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true, workspaceId: true },
  });
  for (const row of rows) {
    await enqueueEventFanout(row.id, row.workspaceId).catch((error) =>
      logger.error("automation.event_recovery_failed", {
        eventId: row.id,
        error: errorMessage(error),
      }),
    );
  }
  return rows.length;
}
