import { Prisma } from "@prisma/client";
import { prismaUnscoped, type AppPrisma } from "../lib/prisma";
import { HttpError } from "../lib/http";

/**
 * The journal deliberately covers business records, not credentials or
 * infrastructure rows. Adding an entity here is the only switch needed for
 * snapshot, pull and push support.
 */
export type SyncEntity = {
  type: string;
  model: string;
  delegate: string;
  softDelete: boolean;
  label: string;
  /** Snapshot-only entities are imported by a desktop, never pushed back. */
  push?: boolean;
  /** Child rows that reach their workspace through a parent relation. */
  workspaceFilter?: (workspaceId: string) => Record<string, unknown>;
};

export const SYNC_ENTITIES: SyncEntity[] = [
  {
    type: "user",
    model: "User",
    delegate: "user",
    softDelete: false,
    label: "User",
    push: false,
  },
  { type: "team", model: "Team", delegate: "team", softDelete: false, label: "Team" },
  { type: "company", model: "Company", delegate: "company", softDelete: true, label: "Company" },
  { type: "contact", model: "Contact", delegate: "contact", softDelete: true, label: "Contact" },
  { type: "pipeline", model: "Pipeline", delegate: "pipeline", softDelete: false, label: "Pipeline" },
  {
    type: "pipelineStage",
    model: "PipelineStage",
    delegate: "pipelineStage",
    softDelete: false,
    label: "Pipeline stage",
    push: false,
    workspaceFilter: (workspaceId) => ({ pipeline: { workspaceId } }),
  },
  { type: "deal", model: "Deal", delegate: "deal", softDelete: true, label: "Deal" },
  { type: "ticket", model: "Ticket", delegate: "ticket", softDelete: true, label: "Ticket" },
  { type: "taskQueue", model: "TaskQueue", delegate: "taskQueue", softDelete: false, label: "Task queue" },
  { type: "task", model: "Task", delegate: "task", softDelete: false, label: "Task" },
  { type: "activity", model: "Activity", delegate: "activity", softDelete: false, label: "Activity" },
  { type: "savedView", model: "SavedView", delegate: "savedView", softDelete: false, label: "Saved view" },
  { type: "customField", model: "CustomField", delegate: "customField", softDelete: false, label: "Custom field" },
  { type: "emailTemplate", model: "EmailTemplate", delegate: "emailTemplate", softDelete: false, label: "Email template" },
  { type: "sequence", model: "Sequence", delegate: "sequence", softDelete: false, label: "Sequence" },
  { type: "product", model: "Product", delegate: "product", softDelete: false, label: "Product" },
  { type: "quote", model: "Quote", delegate: "quote", softDelete: false, label: "Quote" },
  { type: "invoice", model: "Invoice", delegate: "invoice", softDelete: false, label: "Invoice" },
  { type: "creditNote", model: "CreditNote", delegate: "creditNote", softDelete: false, label: "Credit note" },
  { type: "payment", model: "Payment", delegate: "payment", softDelete: false, label: "Payment" },
];

const ENTITY_BY_TYPE = new Map(SYNC_ENTITIES.map((entity) => [entity.type, entity]));
const DMMF_MODELS = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));

type ScalarField = {
  name: string;
  type: string;
  isRequired: boolean;
  hasDefault: boolean;
  isUpdatedAt: boolean;
};

const SCALAR_FIELDS = new Map<string, Map<string, ScalarField>>();
for (const entity of SYNC_ENTITIES) {
  const model = DMMF_MODELS.get(entity.model);
  if (!model) throw new Error(`Sync model ${entity.model} is missing from Prisma.`);
  SCALAR_FIELDS.set(
    entity.type,
    new Map(
      model.fields
        .filter((field) => field.kind === "scalar")
        .map((field) => [
          field.name,
          {
            name: field.name,
            type: field.type,
            isRequired: field.isRequired,
            hasDefault: field.hasDefaultValue,
            isUpdatedAt: Boolean(field.isUpdatedAt),
          },
        ]),
    ),
  );
}

export type SyncChangeRecord = {
  seq: number;
  entityType: string;
  entityId: string;
  operation: string;
  payload: unknown;
  actorId: string | null;
  clientId: string | null;
  clientOpId: string | null;
  createdAt: string;
};

export type SyncPushOperation = {
  opId: string;
  entityType: string;
  entityId: string;
  operation: "upsert" | "delete";
  baseVersion?: string | null;
  payload?: Record<string, unknown> | null;
};

export type SyncPushResult = {
  opId: string;
  entityType: string;
  entityId: string;
  status: "applied" | "conflict" | "rejected";
  seq: number | null;
  serverVersion?: string | null;
  serverRow?: Record<string, unknown> | null;
  /** Machine-readable refusal cause: conflict, validation or dependency. */
  reason?: string;
  error?: string;
};

function jsonValue(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => (typeof item === "bigint" ? item.toString() : item)),
  );
}

function parseJsonPayload(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  return jsonValue(row) as Record<string, unknown>;
}

export async function syncHead(workspaceId: string) {
  const state = await prismaUnscoped.syncState.findUnique({ where: { workspaceId } });
  return {
    serverSeq: state?.lastSeq ?? 0,
    retentionFloorSeq: 0,
    minSupportedCursor: 0,
  };
}

export async function snapshotMetadata(workspaceId: string) {
  const status = await syncHead(workspaceId);
  return {
    ...status,
    watermarkSeq: status.serverSeq,
    entities: SYNC_ENTITIES.map(({ type, label }) => ({ type, label })),
  };
}

export async function snapshotPage(
  workspaceId: string,
  entityType: string,
  after: string | undefined,
  limit: number,
) {
  const entity = ENTITY_BY_TYPE.get(entityType);
  if (!entity) throw new HttpError(400, `Unknown sync entity: ${entityType}`);
  const status = await syncHead(workspaceId);
  const model = (prismaUnscoped as unknown as Record<string, any>)[entity.delegate];
  const workspaceWhere = entity.workspaceFilter ? entity.workspaceFilter(workspaceId) : { workspaceId };
  const rows = (await model.findMany({
    where: workspaceWhere,
    orderBy: { id: "asc" },
    take: limit + 1,
    ...(after ? { cursor: { id: after }, skip: 1 } : {}),
  })) as Record<string, unknown>[];
  const page = rows.slice(0, limit);
  return {
    watermarkSeq: status.serverSeq,
    serverSeq: status.serverSeq,
    entityType,
    records: page.map((row) => ({ entityId: String(row.id), payload: serializeRow(row) })),
    nextAfter: rows.length > limit ? String(page[page.length - 1]?.id ?? "") : null,
    hasMore: rows.length > limit,
  };
}

export async function listChanges(
  workspaceId: string,
  since: number,
  limit: number,
): Promise<{
  changes: SyncChangeRecord[];
  nextCursor: number;
  hasMore: boolean;
  serverSeq: number;
  retentionFloorSeq: number;
}> {
  const status = await syncHead(workspaceId);
  const rows = await prismaUnscoped.syncChange.findMany({
    where: { workspaceId, seq: { gt: since } },
    orderBy: { seq: "asc" },
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  return {
    changes: page.map((row) => ({
      seq: row.seq,
      entityType: row.entityType,
      entityId: row.entityId,
      operation: row.operation,
      payload: parseJsonPayload(row.payload),
      actorId: row.actorId,
      clientId: row.clientId,
      clientOpId: row.clientOpId,
      createdAt: row.createdAt.toISOString(),
    })),
    nextCursor: page.length ? page[page.length - 1].seq : since,
    hasMore: rows.length > limit,
    serverSeq: status.serverSeq,
    retentionFloorSeq: status.retentionFloorSeq,
  };
}

function validateOperationShape(operation: unknown): SyncPushOperation {
  if (!operation || typeof operation !== "object") throw new HttpError(400, "Invalid sync operation.");
  const row = operation as Record<string, unknown>;
  const opId = typeof row.opId === "string" ? row.opId.trim() : "";
  const entityType = typeof row.entityType === "string" ? row.entityType.trim() : "";
  const entityId = typeof row.entityId === "string" ? row.entityId.trim() : "";
  const kind = row.operation;
  if (!opId || opId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(opId)) {
    throw new HttpError(400, "Sync operation id is invalid.");
  }
  const entity = ENTITY_BY_TYPE.get(entityType);
  if (!entity) throw new HttpError(400, `Unknown sync entity: ${entityType}`);
  if (entity.push === false) throw new HttpError(400, `${entity.label} records are read-only through sync.`);
  if (!entityId || entityId.length > 200) throw new HttpError(400, "Sync entity id is invalid.");
  if (kind !== "upsert" && kind !== "delete") throw new HttpError(400, "Sync operation must be upsert or delete.");
  if (row.baseVersion !== undefined && row.baseVersion !== null && typeof row.baseVersion !== "string") {
    throw new HttpError(400, "baseVersion must be an ISO timestamp string.");
  }
  if (kind === "upsert" && (!row.payload || typeof row.payload !== "object" || Array.isArray(row.payload))) {
    throw new HttpError(400, "An upsert requires a payload object.");
  }
  return {
    opId,
    entityType,
    entityId,
    operation: kind,
    baseVersion: typeof row.baseVersion === "string" ? row.baseVersion : null,
    payload: (row.payload as Record<string, unknown> | undefined) ?? null,
  };
}

function scalarData(
  entity: SyncEntity,
  payload: Record<string, unknown>,
  workspaceId: string,
  creating: boolean,
): Record<string, unknown> {
  const fields = SCALAR_FIELDS.get(entity.type);
  if (!fields) throw new HttpError(500, "Sync entity metadata is unavailable.");
  const data: Record<string, unknown> = { workspaceId };
  for (const [key, value] of Object.entries(payload)) {
    if (key === "id" || key === "workspaceId") continue;
    const field = fields.get(key);
    if (!field || field.name === "workspaceId") continue;
    if (value === null || value === undefined) {
      if (field.isRequired && creating) throw new HttpError(400, `${entity.label} field ${key} is required.`);
      data[key] = null;
      continue;
    }
    if (field.type === "DateTime") {
      const date = typeof value === "number" ? new Date(value) : new Date(String(value));
      if (Number.isNaN(date.getTime())) throw new HttpError(400, `${entity.label} field ${key} is not a date.`);
      data[key] = date;
    } else if (field.type === "Boolean") {
      // SQLite journal triggers serialize native booleans as 0/1. Accept those
      // exact values without treating arbitrary strings or numbers as truthy.
      if (typeof value === "boolean") data[key] = value;
      else if (value === 0 || value === 1 || value === "0" || value === "1") data[key] = Number(value) === 1;
      else throw new HttpError(400, `${entity.label} field ${key} must be boolean.`);
    } else if (field.type === "Int" || field.type === "Float" || field.type === "BigInt") {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new HttpError(400, `${entity.label} field ${key} must be numeric.`);
      data[key] = field.type === "BigInt" ? BigInt(Math.trunc(number)) : number;
    } else if (field.type === "Json") {
      data[key] = value;
    } else if (field.type === "Bytes") {
      throw new HttpError(400, `${entity.label} field ${key} cannot be synced as raw bytes.`);
    } else {
      if (typeof value === "object") throw new HttpError(400, `${entity.label} field ${key} must be text.`);
      data[key] = String(value);
    }
  }
  return data;
}

function assertCreateFields(entity: SyncEntity, data: Record<string, unknown>) {
  const fields = SCALAR_FIELDS.get(entity.type);
  if (!fields) return;
  for (const field of fields.values()) {
    if (field.name === "workspaceId" || field.name === "id") continue;
    if (field.isRequired && !field.hasDefault && !field.isUpdatedAt && data[field.name] === undefined) {
      throw new HttpError(400, `${entity.label} field ${field.name} is required.`);
    }
  }
}

function prismaErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as { code?: string }).code : undefined;
}

/** The record a refused operation targeted, but only inside this workspace. */
async function findEntityRow(
  entity: SyncEntity,
  entityId: string,
  workspaceId: string,
): Promise<Record<string, unknown> | null> {
  const model = (prismaUnscoped as unknown as Record<string, any>)[entity.delegate];
  const row = (await model.findUnique({ where: { id: entityId } })) as Record<string, unknown> | null;
  if (!row || row.workspaceId !== workspaceId) return null;
  return row;
}

/**
 * Records a refusal so a replay of the same operation returns it instead of
 * applying again. The server row, when one exists, lets the desktop show both
 * versions and revert to the cloud copy.
 */
async function recordRefusal(
  workspaceId: string,
  clientId: string,
  operation: SyncPushOperation,
  status: "conflict" | "rejected",
  reason: "conflict" | "validation" | "dependency",
  error: string,
  existing: Record<string, unknown> | null,
): Promise<SyncPushResult> {
  const head = await prismaUnscoped.syncState.findUnique({ where: { workspaceId } });
  const result: SyncPushResult = {
    opId: operation.opId,
    entityType: operation.entityType,
    entityId: operation.entityId,
    status,
    seq: head?.lastSeq ?? 0,
    reason,
    error,
    serverVersion: existing?.updatedAt instanceof Date ? existing.updatedAt.toISOString() : null,
    serverRow: existing ? serializeRow(existing) : null,
  };
  await prismaUnscoped.syncReceipt
    .create({
      data: {
        workspaceId,
        clientId,
        opId: operation.opId,
        seq: result.seq ?? 0,
        status,
        result: JSON.stringify(result),
      },
    })
    .catch(() => undefined);
  return result;
}

function receiptResult(receipt: { result: string }): SyncPushResult {
  return JSON.parse(receipt.result) as SyncPushResult;
}

/**
 * Records a refused operation and returns the server copy so the client can
 * show both versions. The receipt is committed in the same transaction, so a
 * retry of the same operation id returns the same conflict instead of being
 * applied.
 */
async function recordConflict(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  clientId: string,
  operation: SyncPushOperation,
  entity: SyncEntity,
  existing: Record<string, unknown>,
  error: string,
): Promise<SyncPushResult> {
  const head = await tx.syncState.findUnique({ where: { workspaceId } });
  const version = existing.updatedAt;
  const result: SyncPushResult = {
    opId: operation.opId,
    entityType: entity.type,
    entityId: operation.entityId,
    status: "conflict",
    seq: head?.lastSeq ?? 0,
    reason: "conflict",
    serverVersion: version instanceof Date ? version.toISOString() : null,
    serverRow: serializeRow(existing),
    error,
  };
  await tx.syncReceipt.create({
    data: {
      workspaceId,
      clientId,
      opId: operation.opId,
      seq: result.seq,
      status: "conflict",
      result: JSON.stringify(result),
    },
  });
  return result;
}

function versionMismatch(baseVersion: string | null | undefined, version: unknown): boolean {
  if (!baseVersion) return false;
  if (!(version instanceof Date)) return true;
  const parsed = new Date(baseVersion);
  if (Number.isNaN(parsed.getTime())) return true;
  return parsed.toISOString() !== version.toISOString();
}

async function applyOperation(workspaceId: string, clientId: string, operation: SyncPushOperation): Promise<SyncPushResult> {
  const entity = ENTITY_BY_TYPE.get(operation.entityType)!;
  const data =
    operation.operation === "upsert"
      ? scalarData(entity, operation.payload ?? {}, workspaceId, true)
      : {};

  try {
    return await prismaUnscoped.$transaction(async (tx) => {
      const existingReceipt = await tx.syncReceipt.findUnique({
        where: { workspaceId_clientId_opId: { workspaceId, clientId, opId: operation.opId } },
      });
      if (existingReceipt) return receiptResult(existingReceipt);

      const model = (tx as unknown as Record<string, any>)[entity.delegate];
      const existing = (await model.findUnique({ where: { id: operation.entityId } })) as
        | Record<string, unknown>
        | null;
      if (existing && existing.workspaceId !== workspaceId) {
        throw new HttpError(409, "That record belongs to another workspace.");
      }

      if (operation.operation === "delete") {
        if (!existing) {
          const head = await tx.syncState.findUnique({ where: { workspaceId } });
          const result: SyncPushResult = {
            opId: operation.opId,
            entityType: entity.type,
            entityId: operation.entityId,
            status: "applied",
            seq: head?.lastSeq ?? 0,
            serverVersion: null,
            serverRow: null,
          };
          await tx.syncReceipt.create({
            data: { workspaceId, clientId, opId: operation.opId, seq: result.seq, status: "applied", result: JSON.stringify(result) },
          });
          return result;
        }
        // A delete built on an older version would discard a newer cloud edit.
        if (versionMismatch(operation.baseVersion, existing.updatedAt)) {
          return recordConflict(
            tx,
            workspaceId,
            clientId,
            operation,
            entity,
            existing,
            "The record changed on another device after this desktop deleted it. Review both versions and choose which one to keep.",
          );
        }
        if (entity.softDelete) {
          await model.update({
            where: { id: operation.entityId },
            data: { deletedAt: new Date(), updatedAt: new Date() },
          });
        } else {
          await model.delete({ where: { id: operation.entityId } });
        }
      } else {
        const version = existing?.updatedAt;
        const tombstone = entity.softDelete && existing?.deletedAt instanceof Date;
        const explicitRestore =
          tombstone &&
          operation.payload?.deletedAt === null &&
          operation.baseVersion &&
          version instanceof Date &&
          version.toISOString() === new Date(operation.baseVersion).toISOString();
        if (tombstone && !explicitRestore) {
          return recordConflict(
            tx,
            workspaceId,
            clientId,
            operation,
            entity,
            existing as Record<string, unknown>,
            "The record was deleted on another device. Restore it explicitly to overwrite the tombstone.",
          );
        }
        if (versionMismatch(operation.baseVersion, version)) {
          return recordConflict(
            tx,
            workspaceId,
            clientId,
            operation,
            entity,
            existing as Record<string, unknown>,
            "The record was updated on another device after this desktop last synced it. Review both versions and choose which one to keep.",
          );
        }

        if (!existing) {
          data.id = operation.entityId;
          assertCreateFields(entity, data);
          await model.create({ data });
        } else {
          await model.update({ where: { id: operation.entityId }, data });
        }
      }

      const head = await tx.syncState.findUnique({ where: { workspaceId } });
      const saved = (await model.findUnique({ where: { id: operation.entityId } })) as Record<string, unknown> | null;
      const result: SyncPushResult = {
        opId: operation.opId,
        entityType: entity.type,
        entityId: operation.entityId,
        status: "applied",
        seq: head?.lastSeq ?? 0,
        serverVersion:
          saved?.updatedAt instanceof Date ? saved.updatedAt.toISOString() : null,
        serverRow: saved ? serializeRow(saved) : null,
      };
      await tx.syncReceipt.create({
        data: { workspaceId, clientId, opId: operation.opId, seq: result.seq, status: "applied", result: JSON.stringify(result) },
      });
      return result;
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (prismaErrorCode(error) === "P2002") {
      const receipt = await prismaUnscoped.syncReceipt.findUnique({
        where: { workspaceId_clientId_opId: { workspaceId, clientId, opId: operation.opId } },
      });
      if (receipt) return receiptResult(receipt);
      return recordRefusal(
        workspaceId,
        clientId,
        operation,
        "rejected",
        "validation",
        "A record with the same unique value already exists in the cloud.",
        await findEntityRow(entity, operation.entityId, workspaceId),
      );
    }
    if (prismaErrorCode(error) === "P2003") {
      // Creating a record before the record it points at has synced fails the
      // foreign key. The desktop retries these once its dependencies arrive.
      return recordRefusal(
        workspaceId,
        clientId,
        operation,
        "rejected",
        "dependency",
        "This change refers to a record that has not reached the cloud yet.",
        await findEntityRow(entity, operation.entityId, workspaceId),
      );
    }
    throw error;
  }
}

export async function pushOperations(
  workspaceId: string,
  clientId: string,
  operations: SyncPushOperation[],
): Promise<{ results: SyncPushResult[]; newCursor: number }> {
  const results: SyncPushResult[] = [];
  for (const operation of operations) {
    const entity = ENTITY_BY_TYPE.get(operation.entityType)!;
    try {
      results.push(await applyOperation(workspaceId, clientId, operation));
    } catch (error) {
      if (error instanceof HttpError && (error.status === 400 || error.status === 409)) {
        const status = error.status === 409 ? "conflict" : "rejected";
        results.push(
          await recordRefusal(
            workspaceId,
            clientId,
            operation,
            status,
            status === "conflict" ? "conflict" : "validation",
            error.message,
            await findEntityRow(entity, operation.entityId, workspaceId).catch(() => null),
          ),
        );
      } else {
        throw error;
      }
    }
  }
  const head = await prismaUnscoped.syncState.findUnique({ where: { workspaceId } });
  return { results, newCursor: head?.lastSeq ?? 0 };
}

export function parsePushOperations(body: unknown): { clientId: string; operations: SyncPushOperation[] } {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  if (!clientId || clientId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(clientId)) {
    throw new HttpError(400, "A valid clientId is required.");
  }
  if (!Array.isArray(input.operations) || input.operations.length === 0 || input.operations.length > 100) {
    throw new HttpError(400, "operations must contain between 1 and 100 entries.");
  }
  return {
    clientId,
    operations: input.operations.map((operation) => validateOperationShape(operation)),
  };
}

export async function touchSyncClient(
  workspaceId: string,
  userId: string,
  clientId: string,
  seq: number,
  platform?: string,
) {
  if (!clientId || !/^[A-Za-z0-9._:-]{1,128}$/.test(clientId)) return;
  const existing = await prismaUnscoped.syncClient.findUnique({
    where: { workspaceId_clientId: { workspaceId, clientId } },
    select: { lastSeenSeq: true },
  });
  const lastSeenSeq = Math.max(existing?.lastSeenSeq ?? 0, seq);
  await prismaUnscoped.syncClient.upsert({
    where: { workspaceId_clientId: { workspaceId, clientId } },
    create: {
      workspaceId,
      clientId,
      userId,
      lastSeenSeq,
      lastSeenAt: new Date(),
      platform: platform?.slice(0, 80) ?? null,
    },
    update: {
      lastSeenSeq,
      lastSeenAt: new Date(),
      platform: platform?.slice(0, 80) ?? undefined,
    },
  });
}

export function syncEntity(type: string): SyncEntity | undefined {
  return ENTITY_BY_TYPE.get(type);
}

export type SyncPrisma = Pick<AppPrisma, "syncState" | "syncChange" | "syncReceipt" | "syncClient">;
