import { PrismaClient } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import "./env";

export const prismaUnscoped = new PrismaClient({
  log: process.env.PRISMA_DEBUG ? ["query", "warn", "error"] : ["warn", "error"],
});

type WorkspaceStore = { workspaceId: string; visibleOwnerIds?: string[] };

export const workspaceContext = new AsyncLocalStorage<WorkspaceStore>();

/** Runs a callback with tenant scoping enabled for the supplied workspace. */
export function runWithWorkspace<T>(workspaceId: string, callback: () => T, scope?: { visibleOwnerIds?: string[] }): T {
  return workspaceContext.run({ workspaceId, ...scope }, callback);
}

export function currentWorkspaceId(): string {
  const id = workspaceContext.getStore()?.workspaceId;
  if (!id) throw new Error("This operation requires a workspace context.");
  return id;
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
  "SequenceRun",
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

function scopedArgs(operation: string, input: unknown, workspaceId: string, model: string, visibleOwnerIds?: string[]) {
  const args = (input && typeof input === "object" ? { ...(input as Record<string, unknown>) } : {}) as Record<string, any>;
  const ownerField = OWNER_FIELD[model];
  const restrict = (current: unknown) => {
    if (!visibleOwnerIds || !ownerField) return current;
    return { AND: [current ?? {}, { [ownerField]: { in: visibleOwnerIds } }] };
  };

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
    args.where = { ...(args.where ?? {}), workspaceId };
    args.create = { ...(args.create ?? {}), workspaceId };
    return args;
  }
  if (WHERE_OPERATIONS.has(operation)) {
    args.where = restrict({ ...(args.where ?? {}), workspaceId });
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
      return query(scopedArgs(operation, args, workspaceId, model, store?.visibleOwnerIds) as typeof args);
    },
  },
}) as unknown as PrismaClient;

export type AppPrisma = PrismaClient;
