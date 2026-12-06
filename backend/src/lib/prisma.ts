import { PrismaClient } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import "./env";

export const prismaUnscoped = new PrismaClient({
  log: process.env.PRISMA_DEBUG ? ["query", "warn", "error"] : ["warn", "error"],
});

type WorkspaceStore = {
  workspaceId: string;
  visibleOwnerIds?: string[];
  accessibleMailboxIds?: string[];
  sharedReadIds?: Record<string, string[]>;
  sharedWriteIds?: Record<string, string[]>;
  /** Set when the request authenticated with an API key, so audits name it. */
  apiKeyId?: string;
  actorType?: "user" | "api_key" | "service_account" | "system";
};

export const workspaceContext = new AsyncLocalStorage<WorkspaceStore>();

/** Runs a callback with tenant scoping enabled for the supplied workspace. */
export function runWithWorkspace<T>(
  workspaceId: string,
  callback: () => T,
  scope?: {
    visibleOwnerIds?: string[];
    accessibleMailboxIds?: string[];
    sharedReadIds?: Record<string, string[]>;
    sharedWriteIds?: Record<string, string[]>;
    apiKeyId?: string;
    actorType?: "user" | "api_key" | "service_account" | "system";
  },
): T {
  return workspaceContext.run({ workspaceId, ...scope }, callback);
}

export function currentWorkspaceId(): string {
  const id = workspaceContext.getStore()?.workspaceId;
  if (!id) throw new Error("This operation requires a workspace context.");
  return id;
}

/** The active request scope, used where a route must mirror the Prisma filters. */
export function currentWorkspaceScope(): WorkspaceStore | undefined {
  return workspaceContext.getStore();
}

const TENANT_MODELS = new Set([
  "User",
  "Team",
  "Pipeline",
  "Company",
  "Contact",
  "Deal",
  "Ticket",
  "TaskQueue",
  "Task",
  "Activity",
  "Conversation",
  "Message",
  "Sequence",
  "Enrollment",
  "EmailTemplate",
  "SavedView",
  "Import",
  "Notification",
  "AuditLog",
  "AppSetting",
  "WorkspaceInvite",
  "CustomField",
  "EmailOutbox",
  "EmailOutboxAttachment",
  "EmailSuppression",
  "EmailSendAttempt",
  "Mailbox",
  "MailboxAccess",
  "MailboxTeamAccess",
  "MailboxFolder",
  "MailboxOAuthApp",
  "MailboxAttachment",
  "RealtimeEvent",
  "SequenceRun",
  "ApiKey",
  "ServiceAccount",
  "RecordShare",
  "Quote",
  "Invoice",
  "CreditNote",
  "Product",
  "Payment",
  "WorkspacePlan",
  "WorkspaceSecret",
  "UsageCounter",
  "AiProposal",
  "Job",
  "DomainEvent",
  "WebhookEndpoint",
  "WebhookDelivery",
  "CalendarFeed",
]);

const READ_OPERATIONS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "aggregate",
  "groupBy",
]);

const OWNER_FIELD: Record<string, string> = {
  Contact: "ownerId",
  Company: "ownerId",
  Deal: "ownerId",
  Ticket: "ownerId",
  Activity: "ownerId",
  Sequence: "ownerId",
  EmailTemplate: "ownerId",
  SavedView: "ownerId",
  Import: "importedById",
  Conversation: "assigneeId",
  Task: "assigneeId",
  Notification: "userId",
  EmailOutbox: "createdById",
};

const WHERE_OPERATIONS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "aggregate",
  "groupBy",
  "update",
  "updateMany",
  "delete",
  "deleteMany",
]);

// Unique lookups reject an `AND` wrapper around their unique input. Add the
// tenant and owner filters as top-level fields instead (Prisma's extended
// WhereUniqueInput supports non-unique filters).
const UNIQUE_WHERE_OPERATIONS = new Set(["findUnique", "findUniqueOrThrow", "update", "delete"]);

const SHARE_RESOURCE: Record<string, string> = {
  Contact: "contact",
  Company: "company",
  Deal: "deal",
  Ticket: "ticket",
};

function scopedArgs(
  operation: string,
  input: unknown,
  workspaceId: string,
  model: string,
  visibleOwnerIds?: string[],
  accessibleMailboxIds?: string[],
  sharedReadIds?: Record<string, string[]>,
  sharedWriteIds?: Record<string, string[]>,
) {
  const args = (input && typeof input === "object" ? { ...(input as Record<string, unknown>) } : {}) as Record<string, any>;
  const ownerField = OWNER_FIELD[model];
  const shareResource = SHARE_RESOURCE[model];
  const sharedFor = (write: boolean) =>
    shareResource ? (write ? sharedWriteIds?.[shareResource] : sharedReadIds?.[shareResource]) : undefined;
  const restrict = (current: unknown, write = false) => {
    if (!visibleOwnerIds || !ownerField) return current;
    const ownerScope = { [ownerField]: { in: visibleOwnerIds } };
    const shared = sharedFor(write);
    // Mailbox access is explicit: a shared mailbox should not disappear from
    // the inbox just because its conversations are unassigned or owned by
    // another team. Team scoping still applies to non-mailbox conversations.
    if (model === "Conversation" && accessibleMailboxIds?.length) {
      return {
        AND: [current ?? {}, { OR: [ownerScope, { mailboxId: { in: accessibleMailboxIds } }] }],
      };
    }
    if (shared?.length) {
      return { AND: [current ?? {}, { OR: [ownerScope, { id: { in: shared } }] }] };
    }
    return { AND: [current ?? {}, ownerScope] };
  };

  if (UNIQUE_WHERE_OPERATIONS.has(operation)) {
    const where = { ...(args.where ?? {}), workspaceId };
    const shared = sharedFor(operation === "update" || operation === "delete");
    if (!visibleOwnerIds || !ownerField) {
      args.where = where;
    } else if (model === "Conversation" && accessibleMailboxIds?.length) {
      args.where = {
        ...where,
        OR: [{ [ownerField]: { in: visibleOwnerIds } }, { mailboxId: { in: accessibleMailboxIds } }],
      };
    } else if (shared?.length) {
      args.where = {
        ...where,
        OR: [{ [ownerField]: { in: visibleOwnerIds } }, { id: { in: shared } }],
      };
    } else {
      args.where = { ...where, [ownerField]: { in: visibleOwnerIds } };
    }
    return args;
  }
  if (READ_OPERATIONS.has(operation)) {
    args.where = restrict({ ...(args.where ?? {}), workspaceId });
    return args;
  }
  if (operation === "create") {
    args.data = { ...(args.data ?? {}), workspaceId };
    return args;
  }
  if (operation === "createMany" || operation === "createManyAndReturn") {
    args.data = Array.isArray(args.data)
      ? args.data.map((row: Record<string, unknown>) => ({ ...row, workspaceId }))
      : { ...(args.data ?? {}), workspaceId };
    return args;
  }
  if (operation === "upsert") {
    const where = { ...(args.where ?? {}), workspaceId };
    args.where =
      visibleOwnerIds && ownerField
        ? { ...where, [ownerField]: { in: visibleOwnerIds } }
        : where;
    args.create = { ...(args.create ?? {}), workspaceId };
    return args;
  }
  if (WHERE_OPERATIONS.has(operation)) {
    args.where = restrict(
      { ...(args.where ?? {}), workspaceId },
      operation === "update" || operation === "updateMany" || operation === "delete" || operation === "deleteMany",
    );
    return args;
  }
  return args;
}

/**
 * Every business table carries a workspaceId. When a request runs inside
 * runWithWorkspace(), reads, writes and deletes are constrained automatically
 * so a missing filter cannot leak another tenant's data.
 */
export const prisma = prismaUnscoped.$extends({
  query: {
    $allOperations({ model, operation, args, query }) {
      const store = workspaceContext.getStore();
      const workspaceId = store?.workspaceId;
      if (!workspaceId || !model || !TENANT_MODELS.has(model)) {
        return query(args);
      }
      return query(
        scopedArgs(
          operation,
          args,
          workspaceId,
          model,
          store?.visibleOwnerIds,
          store?.accessibleMailboxIds,
          store?.sharedReadIds,
          store?.sharedWriteIds,
        ) as typeof args,
      );
    },
  },
}) as unknown as PrismaClient;

export type AppPrisma = PrismaClient;
