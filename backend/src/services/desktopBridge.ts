import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { isPostgres } from "../lib/database";
import { HttpError } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import { decryptWorkspaceSecret, encryptWorkspaceSecret } from "../lib/workspaceSecretsCrypto";
import { SYNC_ENTITIES, type SyncEntity, type SyncPushOperation } from "./sync";

/**
 * The desktop bridge is deliberately a separate local service from the cloud
 * sync API. The cloud API remains the authority; this module only imports the
 * snapshot, applies ordered journal changes, and pushes the local journal.
 */

const LINK_KEY = "desktop.cloudLink";
const HISTORY_KEY = "desktop.cloudHistory";
const ADOPTION_KEY = "desktop.adoption";
const SNAPSHOT_PAGE_SIZE = 250;
const CHANGE_PAGE_SIZE = 200;
const PUSH_BATCH_SIZE = 100;
/** A dependency rejection waits this long, and is retried for this long. */
const DEPENDENCY_RETRY_DELAY_MS = 60_000;
const DEPENDENCY_RETRY_WINDOW_MS = 30 * 60_000;
const WORKER_INTERVAL_MS = 2_000;
const STREAM_RECONNECT_MS = 5_000;

type StoredLink = {
  version: 1;
  cloudUrl: string;
  cloudWorkspaceId: string;
  cloudUserId: string;
  localWorkspaceId: string;
  localUserId: string;
  clientId: string;
  tokenCiphertext: string;
  cursorSeq: number;
  lastPushedSeq: number;
  bootstrapped: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  online: boolean;
  userMap: Record<string, string>;
  /** Local users that do not have cloud accounts; their records map to the API-key owner. */
  userAliases: Record<string, string>;
  /** Base versions have been seeded from a snapshot for this link. */
  versionsSeeded?: boolean;
};

type Link = Omit<StoredLink, "tokenCiphertext"> & { token: string };
type LinkHistory = Omit<StoredLink, "tokenCiphertext">;

/** Durable progress for a local workspace upload that has not finished yet. */
type PendingAdoption = {
  version: 1;
  cloudUrl: string;
  cloudWorkspaceId: string;
  cloudUserId: string;
  localWorkspaceId: string;
  /** Stable across attempts so the cloud's idempotency receipts apply. */
  clientId: string;
  startedAt: string;
  /** Local record ids that belong to this adoption, by entity type. */
  baseline: Record<string, string[]>;
};

type CloudStatus = {
  workspaceId: string;
  userId: string;
  serverSeq: number;
  retentionFloorSeq: number;
  minSupportedCursor: number;
};

type SnapshotMeta = {
  watermarkSeq: number;
  serverSeq: number;
  entities: { type: string; label: string }[];
};

type SnapshotPage = {
  watermarkSeq: number;
  serverSeq: number;
  entityType: string;
  records: { entityId: string; payload: Record<string, unknown> }[];
  nextAfter: string | null;
  hasMore: boolean;
};

type Change = {
  seq: number;
  entityType: string;
  entityId: string;
  operation: "upsert" | "delete";
  payload: Record<string, unknown> | null;
};

type ChangePage = {
  changes: Change[];
  nextCursor: number;
  hasMore: boolean;
  serverSeq: number;
  retentionFloorSeq: number;
};

type PushResult = {
  opId: string;
  entityType: string;
  entityId: string;
  status: "applied" | "conflict" | "rejected";
  seq: number | null;
  serverVersion?: string | null;
  serverRow?: Record<string, unknown> | null;
  reason?: string;
  error?: string;
};

type PushResponse = {
  results: PushResult[];
  newCursor: number;
};

export type DesktopSyncStatus = {
  linked: boolean;
  cloudUrl: string | null;
  online: boolean;
  lastSyncAt: string | null;
  pending: number;
  /** Local changes the cloud refused because the record changed elsewhere. */
  conflicts: number;
  localRecords: number;
  adoptionPending: boolean;
  lastError: string | null;
};

export type DesktopConflict = {
  entityType: string;
  entityId: string;
  label: string;
  operation: string;
  error: string;
  baseVersion: string | null;
  serverVersion: string | null;
  /** The cloud deleted the record after the change was refused. */
  serverDeleted: boolean;
  /** Why the cloud refused: "conflict", "validation" or "dependency". */
  reason: string;
  createdAt: string;
  local: Record<string, unknown> | null;
  server: Record<string, unknown> | null;
};

export function desktopMode(): boolean {
  return process.env.DESKTOP_MODE === "1";
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeCloudUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "Enter the address of your Moonlight cloud instance.");
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new HttpError(400, "Enter a valid cloud URL, for example https://crm.example.com.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "Do not put credentials in the cloud URL.");
  }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new HttpError(400, "Cloud links must use HTTPS. Plain HTTP is allowed only for localhost.");
  }
  return url.toString().replace(/\/+$/, "");
}

function parseLink(value: string): Link {
  const stored = JSON.parse(value) as StoredLink;
  if (stored.version !== 1 || !stored.tokenCiphertext || !stored.cloudUrl) {
    throw new Error("Unknown desktop cloud-link format.");
  }
  return {
    ...stored,
    userAliases: stored.userAliases ?? {},
    token: decryptWorkspaceSecret(stored.tokenCiphertext),
  };
}

function storedLink(link: Link): StoredLink {
  const { token, ...rest } = link;
  void token;
  return { ...rest, tokenCiphertext: encryptWorkspaceSecret(token) };
}

async function saveLink(link: Link): Promise<void> {
  await prismaUnscoped.appSetting.upsert({
    where: { workspaceId_key: { workspaceId: link.localWorkspaceId, key: LINK_KEY } },
    create: { workspaceId: link.localWorkspaceId, key: LINK_KEY, value: JSON.stringify(storedLink(link)) },
    update: { value: JSON.stringify(storedLink(link)) },
  });
}

async function loadLink(localWorkspaceId?: string): Promise<Link | null> {
  const row = localWorkspaceId
    ? await prismaUnscoped.appSetting.findUnique({
        where: { workspaceId_key: { workspaceId: localWorkspaceId, key: LINK_KEY } },
      })
    : await prismaUnscoped.appSetting.findFirst({
        where: { key: LINK_KEY },
        orderBy: { updatedAt: "desc" },
      });
  if (!row) return null;
  try {
    return parseLink(row.value);
  } catch (error) {
    throw new HttpError(
      500,
      `The desktop cloud link could not be decrypted. Disconnect and link again. ${error instanceof Error ? error.message : ""}`.trim(),
    );
  }
}

export async function clearDesktopLink(workspaceId: string): Promise<void> {
  const link = await loadLink(workspaceId).catch(() => null);
  if (link) {
    // Keep only non-secret resume metadata. The API key is never retained after
    // a disconnect; reconnecting requires a fresh key.
    const { tokenCiphertext, ...history } = storedLink(link);
    void tokenCiphertext;
    await prismaUnscoped.appSetting
      .upsert({
        where: { workspaceId_key: { workspaceId, key: HISTORY_KEY } },
        create: { workspaceId, key: HISTORY_KEY, value: JSON.stringify(history) },
        update: { value: JSON.stringify(history) },
      })
      .catch(() => undefined);
  }
  await prismaUnscoped.appSetting.deleteMany({ where: { workspaceId, key: LINK_KEY } });
}

async function loadLinkHistory(workspaceId: string): Promise<LinkHistory | null> {
  const row = await prismaUnscoped.appSetting.findUnique({
    where: { workspaceId_key: { workspaceId, key: HISTORY_KEY } },
  });
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as LinkHistory;
    if (parsed.version !== 1 || !parsed.cloudWorkspaceId || !parsed.cloudUrl) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function loadPendingAdoption(workspaceId: string): Promise<PendingAdoption | null> {
  const row = await prismaUnscoped.appSetting.findUnique({
    where: { workspaceId_key: { workspaceId, key: ADOPTION_KEY } },
  });
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as PendingAdoption;
    if (
      parsed.version !== 1 ||
      !parsed.cloudWorkspaceId ||
      !parsed.cloudUrl ||
      !parsed.clientId ||
      !parsed.baseline
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function savePendingAdoption(pending: PendingAdoption): Promise<void> {
  await prismaUnscoped.appSetting.upsert({
    where: { workspaceId_key: { workspaceId: pending.localWorkspaceId, key: ADOPTION_KEY } },
    create: {
      workspaceId: pending.localWorkspaceId,
      key: ADOPTION_KEY,
      value: JSON.stringify(pending),
    },
    update: { value: JSON.stringify(pending) },
  });
}

async function clearPendingAdoption(workspaceId: string): Promise<void> {
  await prismaUnscoped.appSetting.deleteMany({ where: { workspaceId, key: ADOPTION_KEY } });
}

function adoptionMatchesLink(pending: PendingAdoption, link: Link): boolean {
  return (
    pending.localWorkspaceId === link.localWorkspaceId &&
    pending.cloudWorkspaceId === link.cloudWorkspaceId &&
    pending.cloudUserId === link.cloudUserId &&
    pending.cloudUrl === link.cloudUrl
  );
}

async function pendingCount(link: Link): Promise<number> {
  return prismaUnscoped.syncChange.count({
    where: { workspaceId: link.localWorkspaceId, seq: { gt: link.lastPushedSeq } },
  });
}

function versionKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}

/**
 * Journal payloads reach the desktop in the database's own encoding: SQLite
 * serializes DateTime columns as epoch milliseconds while PostgreSQL emits ISO
 * strings. Every stored base version is normalized to ISO so a comparison with
 * the cloud's `updatedAt` is exact.
 */
function normalizeVersion(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  // PostgreSQL journal payloads come from `timestamp without time zone`, so
  // they carry no offset. Parsing them as local time shifts the stored base
  // version on desktops outside UTC, which makes every later push look stale.
  const naive = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text);
  const date = new Date(naive ? `${text.replace(" ", "T")}Z` : text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function payloadVersion(payload: Record<string, unknown> | null | undefined): string | null {
  return normalizeVersion(payload?.updatedAt);
}

async function loadBaseVersions(
  workspaceId: string,
  entities: { entityType: string; entityId: string }[],
): Promise<Map<string, string>> {
  if (!entities.length) return new Map();
  const rows = await prismaUnscoped.syncBaseVersion.findMany({
    where: { workspaceId, OR: entities.map(({ entityType, entityId }) => ({ entityType, entityId })) },
    select: { entityType: true, entityId: true, version: true },
  });
  return new Map(rows.map((row) => [versionKey(row.entityType, row.entityId), row.version]));
}

async function saveBaseVersion(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  entityType: string,
  entityId: string,
  version: string | null,
): Promise<void> {
  const where = { workspaceId_entityType_entityId: { workspaceId, entityType, entityId } };
  if (version) {
    await tx.syncBaseVersion.upsert({
      where,
      create: { workspaceId, entityType, entityId, version },
      update: { version },
    });
    return;
  }
  await tx.syncBaseVersion.deleteMany({ where: { workspaceId, entityType, entityId } });
}

/** A local record edit that the cloud refused, kept until the user decides. */
async function saveConflict(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  operation: SyncPushOperation,
  localPayload: string | null,
  baseVersion: string | null,
  result: PushResult | undefined,
): Promise<void> {
  const where = {
    workspaceId_entityType_entityId: {
      workspaceId,
      entityType: operation.entityType,
      entityId: operation.entityId,
    },
  };
  const data = {
    operation: operation.operation,
    payload: localPayload,
    baseVersion,
    serverVersion: normalizeVersion(result?.serverVersion),
    serverRow: result?.serverRow ? JSON.stringify(result.serverRow) : null,
    serverDeleted: false,
    reason: result?.reason ?? (result?.status === "rejected" ? "validation" : "conflict"),
    error: result?.error ?? "The cloud did not accept this change.",
  };
  await tx.syncConflict.upsert({
    where,
    create: {
      workspaceId,
      entityType: operation.entityType,
      entityId: operation.entityId,
      ...data,
    },
    update: data,
  });
}

const LOCAL_RECORD_TYPES = [
  "contact",
  "company",
  "deal",
  "ticket",
  "task",
  "activity",
  "quote",
  "invoice",
  "creditNote",
  "product",
  "sequence",
  "emailTemplate",
  "savedView",
  "customField",
];

async function localRecordCount(workspaceId: string): Promise<number> {
  let total = 0;
  for (const type of LOCAL_RECORD_TYPES) {
    const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
    if (!entity) continue;
    const model = (prismaUnscoped as unknown as Record<string, any>)[entity.delegate];
    total += await model.count({ where: { workspaceId } });
  }
  return total;
}

export async function desktopStatus(workspaceId: string): Promise<DesktopSyncStatus> {
  let link: Link | null = null;
  try {
    link = await loadLink(workspaceId);
  } catch (error) {
    return {
      linked: true,
      cloudUrl: null,
      online: false,
      lastSyncAt: null,
      pending: 0,
      conflicts: 0,
      localRecords: await localRecordCount(workspaceId),
      adoptionPending: false,
      lastError: error instanceof Error ? error.message : "The desktop cloud link is unreadable.",
    };
  }
  if (!link) {
    return {
      linked: false,
      cloudUrl: null,
      online: false,
      lastSyncAt: null,
      pending: await prismaUnscoped.syncChange.count({ where: { workspaceId } }),
      conflicts: await prismaUnscoped.syncConflict.count({ where: { workspaceId } }),
      localRecords: await localRecordCount(workspaceId),
      adoptionPending: Boolean(await loadPendingAdoption(workspaceId)),
      lastError: null,
    };
  }
  return {
    linked: true,
    cloudUrl: link.cloudUrl,
    online: link.online,
    lastSyncAt: link.lastSyncAt,
    pending: await pendingCount(link),
    conflicts: await prismaUnscoped.syncConflict.count({ where: { workspaceId } }),
    localRecords: await localRecordCount(workspaceId),
    adoptionPending: false,
    lastError: link.lastError,
  };
}

function cloudHeaders(link: Link): Record<string, string> {
  return {
    Authorization: `Bearer ${link.token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Moonlight-Client": "desktop",
  };
}

async function cloudJson<T>(link: Link, path: string, init: RequestInit = {}): Promise<T> {
  try {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(cloudHeaders(link))) headers.set(name, value);
    const response = await fetch(`${link.cloudUrl}/api${path}`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers,
    });
    if (!response.ok) {
      let message = `The cloud instance returned ${response.status}.`;
      try {
        const body = (await response.json()) as { error?: unknown; message?: unknown };
        if (typeof body.error === "string") message = body.error;
        else if (typeof body.message === "string") message = body.message;
      } catch {
        /* non-JSON cloud error */
      }
      throw new HttpError(response.status === 401 ? 401 : response.status === 403 ? 403 : 502, message);
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const timedOut =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    throw new HttpError(
      502,
      timedOut
        ? "The cloud instance did not respond in time."
        : "Could not reach the cloud instance. Check the URL and this computer's connection.",
    );
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 500);
  return "Desktop sync failed.";
}

const MODEL_FIELDS = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.name,
    new Map(model.fields.filter((field) => field.kind === "scalar").map((field) => [field.name, field])),
  ]),
);

const USER_REF_FIELDS = new Set([
  "ownerId",
  "assigneeId",
  "createdById",
  "updatedById",
  "leadId",
  "userId",
  "actorId",
]);

function entityMeta(type: string): SyncEntity {
  const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
  if (!entity) throw new HttpError(400, `Unknown sync entity: ${type}`);
  return entity;
}

function coerceValue(fieldType: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (fieldType === "DateTime") {
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (fieldType === "Boolean") {
    return value === true || value === 1 || value === "1" || value === "true";
  }
  if (fieldType === "Int" || fieldType === "Float" || fieldType === "BigInt") {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  if (fieldType === "Json") {
    if (typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    }
    return value;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

function localPayload(
  entity: SyncEntity,
  payload: Record<string, unknown>,
  workspaceId: string,
  userMap: Record<string, string>,
): Record<string, unknown> {
  const fields = MODEL_FIELDS.get(entity.model);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "workspaceId" || key === "baseVersion") continue;
    const field = fields?.get(key);
    if (!field) continue;
    if (USER_REF_FIELDS.has(key) && typeof value === "string") {
      const mapped = userMap[value];
      if (!mapped) {
        if (field.isRequired) throw new HttpError(400, `A ${entity.label} references a user that is not on this desktop.`);
        data[key] = null;
        continue;
      }
      data[key] = mapped;
      continue;
    }
    data[key] = coerceValue(field.type, value);
  }
  if (entity.type !== "pipelineStage" && entity.type !== "user") {
    data.workspaceId = workspaceId;
  }
  return data;
}

async function localHead(workspaceId: string): Promise<number> {
  const row = await prismaUnscoped.syncState.findUnique({ where: { workspaceId } });
  return row?.lastSeq ?? 0;
}

/**
 * Replacing or importing a workspace touches tables out of dependency order.
 * SQLite defers its foreign keys for the transaction; PostgreSQL enforces them
 * immediately, so it relies on the delete/insert order instead.
 */
async function deferForeignKeys(tx: Prisma.TransactionClient): Promise<void> {
  if (!isPostgres()) await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON");
}

async function clearLocalRecords(workspaceId: string): Promise<void> {
  await prismaUnscoped.$transaction(async (tx) => {
    await deferForeignKeys(tx);
    await tx.user.updateMany({ where: { workspaceId }, data: { teamId: null } });
    const order = [
      "payment",
      "creditNote",
      "invoice",
      "quote",
      "product",
      "sequence",
      "emailTemplate",
      "savedView",
      "customField",
      "activity",
      "task",
      "taskQueue",
      "deal",
      "ticket",
      "contact",
      "company",
      "pipelineStage",
      "pipeline",
      "team",
    ];
    for (const type of order) {
      const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
      if (!entity || entity.type === "user") continue;
      const model = (tx as unknown as Record<string, any>)[entity.delegate];
      if (entity.workspaceFilter) {
        await model.deleteMany({ where: entity.workspaceFilter(workspaceId) });
      } else {
        await model.deleteMany({ where: { workspaceId } });
      }
    }
  });
}

async function importUser(
  tx: Prisma.TransactionClient,
  payload: Record<string, unknown>,
  workspaceId: string,
  userMap: Record<string, string>,
  pendingTeams: Map<string, string>,
): Promise<void> {
  const cloudId = String(payload.id ?? "");
  const email = String(payload.email ?? "");
  if (!cloudId || !email) return;
  if (userMap[cloudId]) return;
  const existing = await tx.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    userMap[cloudId] = existing.id;
    return;
  }
  const fields = MODEL_FIELDS.get("User");
  const data: Record<string, unknown> = {
    id: cloudId,
    workspaceId,
    teamId: null,
  };
  for (const [key, value] of Object.entries(payload)) {
    if (["id", "workspaceId", "teamId", "twoFactorEnabled", "bootstrapSetupRequired", "bootstrapSetupCompletedAt"].includes(key)) {
      continue;
    }
    const field = fields?.get(key);
    if (!field) continue;
    data[key] = coerceValue(field.type, value);
  }
  if (typeof payload.teamId === "string") pendingTeams.set(cloudId, payload.teamId);
  await tx.user.create({ data: data as Prisma.UserCreateInput });
  userMap[cloudId] = cloudId;
}

async function importRecord(
  tx: Prisma.TransactionClient,
  entity: SyncEntity,
  payload: Record<string, unknown>,
  workspaceId: string,
  userMap: Record<string, string>,
): Promise<void> {
  if (entity.type === "user") return;
  if (entity.type === "team") {
    const leadId = typeof payload.leadId === "string" ? userMap[payload.leadId] ?? null : null;
    const data = { ...localPayload(entity, payload, workspaceId, userMap), leadId };
    await (tx as unknown as Record<string, any>).team.upsert({
      where: { id: String(payload.id) },
      create: data,
      update: data,
    });
    return;
  }
  const data = localPayload(entity, payload, workspaceId, userMap);
  const id = String(payload.id ?? "");
  if (!id) throw new HttpError(500, `Cloud ${entity.label} row has no id.`);
  await (tx as unknown as Record<string, any>)[entity.delegate].upsert({
    where: { id },
    create: data,
    update: data,
  });
}

async function importPage(
  page: SnapshotPage,
  workspaceId: string,
  userMap: Record<string, string>,
  pendingTeams: Map<string, string>,
): Promise<void> {
  const entity = entityMeta(page.entityType);
  await prismaUnscoped.$transaction(async (tx) => {
    await deferForeignKeys(tx);
    const versions: { workspaceId: string; entityType: string; entityId: string; version: string }[] = [];
    for (const record of page.records) {
      if (entity.type === "user") {
        await importUser(tx, record.payload, workspaceId, userMap, pendingTeams);
      } else {
        await importRecord(tx, entity, record.payload, workspaceId, userMap);
        const version = payloadVersion(record.payload);
        if (version) {
          versions.push({ workspaceId, entityType: entity.type, entityId: record.entityId, version });
        }
      }
    }
    // Snapshot rows are the baseline every later local edit is rebased on.
    if (versions.length) await tx.syncBaseVersion.createMany({ data: versions });
  });
}

async function bootstrap(link: Link, preserveLocal = false): Promise<Link> {
  const meta = await cloudJson<SnapshotMeta>(link, `/sync/snapshot?clientId=${encodeURIComponent(link.clientId)}&platform=desktop`);
  if (!preserveLocal) await clearLocalRecords(link.localWorkspaceId);
  // A fresh snapshot replaces the whole local picture, including the versions
  // local edits are compared against and any queued conflicts.
  await prismaUnscoped.syncBaseVersion.deleteMany({ where: { workspaceId: link.localWorkspaceId } });
  await prismaUnscoped.syncConflict.deleteMany({ where: { workspaceId: link.localWorkspaceId } });

  // Always map the cloud API-key owner to the local signed-in administrator.
  // Imported records still show other cloud users by name.
  const userMap: Record<string, string> = { [link.cloudUserId]: link.localUserId };
  const pendingTeams = new Map<string, string>();
  const importOrder = [
    "user",
    "team",
    "pipeline",
    "pipelineStage",
    "company",
    "contact",
    "deal",
    "ticket",
    "taskQueue",
    "task",
    "activity",
    "savedView",
    "customField",
    "emailTemplate",
    "sequence",
    "product",
    "quote",
    "invoice",
    "creditNote",
    "payment",
  ];

  const available = new Set(meta.entities.map((entity) => entity.type));
  for (const type of importOrder) {
    if (!available.has(type)) continue;
    let after: string | null = null;
    for (;;) {
      const suffix: string = after ? `&after=${encodeURIComponent(after)}` : "";
      const page: SnapshotPage = await cloudJson<SnapshotPage>(
        link,
        `/sync/snapshot?entity=${encodeURIComponent(type)}&limit=${SNAPSHOT_PAGE_SIZE}${suffix}`,
      );
      await importPage(page, link.localWorkspaceId, userMap, pendingTeams);
      if (!page.hasMore || !page.nextAfter) break;
      after = page.nextAfter;
    }
  }

  // User.teamId is intentionally imported after teams so circular user/team
  // references cannot violate a foreign key while the snapshot is loading.
  for (const [cloudUserId, teamId] of pendingTeams) {
    const localUserId = userMap[cloudUserId];
    if (localUserId) {
      await prismaUnscoped.user.updateMany({
        where: { id: localUserId, workspaceId: link.localWorkspaceId },
        data: { teamId },
      });
    }
  }

  // Importing rows fires the local journal triggers. Those are snapshot rows,
  // not local edits, so discard them before the worker starts pushing.
  await prismaUnscoped.syncChange.deleteMany({ where: { workspaceId: link.localWorkspaceId } });
  const head = await localHead(link.localWorkspaceId);
  return {
    ...link,
    cursorSeq: meta.watermarkSeq,
    lastPushedSeq: head,
    bootstrapped: true,
    versionsSeeded: true,
    online: true,
    lastError: null,
    lastSyncAt: new Date().toISOString(),
    userMap,
  };
}

async function applyCloudChange(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  change: Change,
  userMap: Record<string, string>,
): Promise<void> {
  const entity = SYNC_ENTITIES.find((candidate) => candidate.type === change.entityType);
  if (!entity || entity.type === "user") return;
  const model = (tx as unknown as Record<string, any>)[entity.delegate];
  const existing = await model.findUnique({ where: { id: change.entityId } });
  if (change.operation === "delete") {
    if (!existing) return;
    if (entity.softDelete) {
      await model.update({
        where: { id: change.entityId },
        data: { deletedAt: new Date(), updatedAt: new Date() },
      });
    } else {
      await model.delete({ where: { id: change.entityId } });
    }
    return;
  }
  if (!change.payload) return;
  const data = localPayload(entity, change.payload, workspaceId, userMap);
  if (data.createdAt === null) delete data.createdAt;
  if (data.updatedAt === null) delete data.updatedAt;
  // Upsert uses Prisma's unchecked update input, which accepts the scalar
  // foreign keys (ownerId, companyId, ...) present in journal payloads.
  const updateData = { ...data };
  delete updateData.id;
  delete updateData.workspaceId;
  // Immutable/server-managed timestamps belong to the local row, not this update.
  delete updateData.createdAt;
  delete updateData.updatedAt;
  await model.upsert({
    where: { id: change.entityId },
    create: { ...data, id: change.entityId },
    update: updateData,
  });
}

async function pull(link: Link): Promise<Link> {
  let current = link;
  for (;;) {
    const page = await cloudJson<ChangePage>(
      current,
      `/sync/changes?since=${current.cursorSeq}&limit=${CHANGE_PAGE_SIZE}&clientId=${encodeURIComponent(current.clientId)}&platform=desktop`,
    );
    if (page.retentionFloorSeq > current.cursorSeq) {
      throw new HttpError(409, "This desktop has been offline longer than the cloud journal retention window. Link it again to rebuild from a fresh snapshot.");
    }
    if (page.changes.length) {
      await prismaUnscoped.$transaction(async (tx) => {
        const before = (await tx.syncState.findUnique({ where: { workspaceId: current.localWorkspaceId } }))?.lastSeq ?? 0;
        // A record with an unsent local edit, or one whose edit was refused and
        // is waiting for the user's choice, is settled by the push or the
        // conflict resolution, never by overwriting it with the cloud copy here.
        const queuedChanges = await tx.syncChange.findMany({
          where: { workspaceId: current.localWorkspaceId },
          select: { entityType: true, entityId: true },
        });
        const queuedConflicts = await tx.syncConflict.findMany({
          where: { workspaceId: current.localWorkspaceId },
          select: { entityType: true, entityId: true },
        });
        const conflicted = new Set(queuedConflicts.map((row) => versionKey(row.entityType, row.entityId)));
        const pending = new Set(
          [...queuedChanges, ...queuedConflicts]
            .filter((row) => SYNC_ENTITIES.find((entity) => entity.type === row.entityType)?.push !== false)
            .map((row) => versionKey(row.entityType, row.entityId)),
        );
        for (const change of page.changes) {
          if (pending.has(versionKey(change.entityType, change.entityId))) {
            // The record is skipped, but the cloud copy it is compared against
            // may have moved again, or been deleted. Keep the queued conflict
            // current so resolving with the cloud version reflects the newest
            // cloud state instead of restoring a stale row.
            if (conflicted.has(versionKey(change.entityType, change.entityId))) {
              const entity = SYNC_ENTITIES.find((candidate) => candidate.type === change.entityType);
              // A cloud delete is either a delete change or, for a soft-deleted
              // record, an update whose row carries deletedAt. Both leave only a
              // tombstone on the cloud.
              const tombstone = Boolean(
                change.operation !== "delete" &&
                  entity?.softDelete &&
                  change.payload &&
                  change.payload.deletedAt != null,
              );
              const deleted = change.operation === "delete" || tombstone;
              const version = change.payload ? payloadVersion(change.payload) : null;
              await tx.syncConflict.update({
                where: {
                  workspaceId_entityType_entityId: {
                    workspaceId: current.localWorkspaceId,
                    entityType: change.entityType,
                    entityId: change.entityId,
                  },
                },
                data: {
                  serverDeleted: deleted,
                  // A tombstone keeps its version: choosing keep-local must be
                  // able to restore the record on top of exactly that version.
                  serverVersion: deleted && !tombstone ? null : version,
                  serverRow: deleted || !change.payload ? null : JSON.stringify(change.payload),
                },
              });
            }
            continue;
          }
          await applyCloudChange(tx, current.localWorkspaceId, change, current.userMap);
          const entity = SYNC_ENTITIES.find((candidate) => candidate.type === change.entityType);
          if (entity && entity.type !== "user") {
            await saveBaseVersion(
              tx,
              current.localWorkspaceId,
              change.entityType,
              change.entityId,
              change.operation === "delete" ? null : payloadVersion(change.payload),
            );
          }
        }
        // The apply must not be echoed back through the desktop outbox.
        await tx.syncChange.deleteMany({
          where: { workspaceId: current.localWorkspaceId, seq: { gt: before } },
        });
      });
      current = { ...current, cursorSeq: page.nextCursor };
      await saveLink(current);
    }
    if (!page.hasMore) {
      if (!page.changes.length) current = { ...current, cursorSeq: page.serverSeq };
      break;
    }
  }
  return current;
}

function pushPayload(
  entity: SyncEntity,
  payload: Record<string, unknown> | null,
  link: Link,
): Record<string, unknown> | null {
  if (!payload) return null;
  const reverse = new Map(Object.entries(link.userMap).map(([cloud, local]) => [local, cloud]));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "workspaceId" || key === "baseVersion") continue;
    if (USER_REF_FIELDS.has(key) && typeof value === "string") {
      out[key] =
        reverse.get(value) ??
        link.userAliases[value] ??
        (value === link.localUserId ? link.cloudUserId : value);
      continue;
    }
    out[key] = value;
  }
  // The server derives the tenant and entity id from the authenticated request
  // and operation envelope; never let a local workspace id cross the boundary.
  return out;
}

async function push(link: Link): Promise<Link> {
  let current = link;
  for (;;) {
    const rows = await prismaUnscoped.syncChange.findMany({
      where: { workspaceId: current.localWorkspaceId, seq: { gt: current.lastPushedSeq } },
      orderBy: { seq: "asc" },
      take: PUSH_BATCH_SIZE,
    });
    if (!rows.length) return current;
    const maxSeq = rows[rows.length - 1].seq;

    // Records the cloud never accepts back (users, pipeline stages) are
    // consumed here; they have no operation to send.
    const operations: {
      operation: SyncPushOperation;
      localPayload: string | null;
      baseVersion: string | null;
    }[] = [];
    for (const row of rows) {
      const entity = SYNC_ENTITIES.find((candidate) => candidate.type === row.entityType);
      if (!entity || entity.push === false) continue;
      let payload: Record<string, unknown> | null = null;
      if (row.operation !== "delete" && row.payload) {
        try {
          payload = JSON.parse(row.payload) as Record<string, unknown>;
        } catch {
          payload = null;
        }
      }
      operations.push({
        operation: {
          opId: row.id,
          entityType: row.entityType,
          entityId: row.entityId,
          operation: row.operation === "delete" ? "delete" : "upsert",
          payload: pushPayload(entity, payload, current),
        },
        localPayload: row.operation === "delete" ? null : row.payload,
        baseVersion: null,
      });
    }

    if (!operations.length) {
      await prismaUnscoped.syncChange.deleteMany({
        where: { workspaceId: current.localWorkspaceId, seq: { lte: maxSeq } },
      });
      current = { ...current, lastPushedSeq: maxSeq };
      await saveLink(current);
      continue;
    }

    // Send the version this desktop last saw so the cloud can tell a fresh edit
    // from one that would overwrite a concurrent change.
    const versions = await loadBaseVersions(
      current.localWorkspaceId,
      operations.map(({ operation }) => operation),
    );
    for (const entry of operations) {
      entry.baseVersion = versions.get(versionKey(entry.operation.entityType, entry.operation.entityId)) ?? null;
    }

    const response = await cloudJson<PushResponse>(current, "/sync/push", {
      method: "POST",
      body: JSON.stringify({
        clientId: current.clientId,
        platform: "desktop",
        operations: operations.map(({ operation, baseVersion }) =>
          baseVersion ? { ...operation, baseVersion } : operation,
        ),
      }),
    });
    const resultById = new Map(response.results.map((result) => [result.opId, result]));

    let failures = 0;
    await prismaUnscoped.$transaction(async (tx) => {
      for (const { operation, localPayload, baseVersion } of operations) {
        const result = resultById.get(operation.opId);
        if (result?.status === "applied") {
          await saveBaseVersion(
            tx,
            current.localWorkspaceId,
            operation.entityType,
            operation.entityId,
            normalizeVersion(result.serverVersion),
          );
          continue;
        }
        // Never drop a change the cloud refused. Keep the local payload next to
        // the server copy so the user can choose which version wins.
        failures += 1;
        await saveConflict(tx, current.localWorkspaceId, operation, localPayload, baseVersion, result);
      }
      await tx.syncChange.deleteMany({
        where: { workspaceId: current.localWorkspaceId, seq: { lte: maxSeq } },
      });
    });

    current = {
      ...current,
      lastPushedSeq: maxSeq,
      lastError: failures
        ? `${failures} local change${failures === 1 ? "" : "s"} could not be applied because the cloud copy changed. Your version was kept on this computer.`
        : null,
    };
    await saveLink(current);
  }
}

/**
 * A link created before conflict detection existed has no base versions. Seed
 * them from the cloud snapshot once, so the next local edit is compared against
 * the version the desktop actually last saw.
 */
async function seedBaseVersions(link: Link): Promise<Link> {
  const pending = new Set(
    (
      await prismaUnscoped.syncChange.findMany({
        where: { workspaceId: link.localWorkspaceId },
        select: { entityType: true, entityId: true },
      })
    )
      .filter((row) => SYNC_ENTITIES.find((entity) => entity.type === row.entityType)?.push !== false)
      .map((row) => versionKey(row.entityType, row.entityId)),
  );
  // A previous attempt may have been interrupted, so never insert a pair twice.
  const seeded = new Set(
    (
      await prismaUnscoped.syncBaseVersion.findMany({
        where: { workspaceId: link.localWorkspaceId },
        select: { entityType: true, entityId: true },
      })
    ).map((row) => versionKey(row.entityType, row.entityId)),
  );
  const meta = await cloudJson<SnapshotMeta>(
    link,
    `/sync/snapshot?clientId=${encodeURIComponent(link.clientId)}&platform=desktop`,
  );
  for (const { type } of meta.entities) {
    const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
    if (!entity || entity.type === "user") continue;
    let after: string | null = null;
    for (;;) {
      const suffix: string = after ? `&after=${encodeURIComponent(after)}` : "";
      const page: SnapshotPage = await cloudJson<SnapshotPage>(
        link,
        `/sync/snapshot?entity=${encodeURIComponent(type)}&limit=${SNAPSHOT_PAGE_SIZE}${suffix}`,
      );
      const data = page.records
        .filter(
          (record) =>
            !pending.has(versionKey(type, record.entityId)) && !seeded.has(versionKey(type, record.entityId)),
        )
        .map((record) => ({
          workspaceId: link.localWorkspaceId,
          entityType: type,
          entityId: record.entityId,
          version: payloadVersion(record.payload),
        }))
        .filter((record): record is { workspaceId: string; entityType: string; entityId: string; version: string } =>
          record.version !== null,
        );
      for (let index = 0; index < data.length; index += 500) {
        await prismaUnscoped.syncBaseVersion.createMany({ data: data.slice(index, index + 500) });
      }
      for (const record of data) seeded.add(versionKey(record.entityType, record.entityId));
      if (!page.hasMore || !page.nextAfter) break;
      after = page.nextAfter;
    }
  }
  const next = { ...link, versionsSeeded: true };
  await saveLink(next);
  return next;
}

function parseStoredJson(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Local ids are already local here, so only the scalar shape is normalized. */
function recordData(
  entity: SyncEntity,
  payload: Record<string, unknown>,
  workspaceId: string,
): Record<string, unknown> {
  const fields = MODEL_FIELDS.get(entity.model);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === "id" || key === "workspaceId" || key === "baseVersion") continue;
    const field = fields?.get(key);
    if (!field) continue;
    data[key] = coerceValue(field.type, value);
  }
  if (entity.type !== "pipelineStage") data.workspaceId = workspaceId;
  return data;
}

async function applyLocalEdit(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  entity: SyncEntity,
  entityId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const model = (tx as unknown as Record<string, any>)[entity.delegate];
  const data = recordData(entity, payload, workspaceId);
  const existing = await model.findUnique({ where: { id: entityId } });
  if (!existing) {
    await model.create({ data: { ...data, id: entityId } });
    return;
  }
  const update = { ...data };
  delete update.workspaceId;
  delete update.createdAt;
  delete update.updatedAt;
  await model.update({ where: { id: entityId }, data: update });
}

async function applyLocalDeletion(
  tx: Prisma.TransactionClient,
  entity: SyncEntity,
  entityId: string,
): Promise<void> {
  const model = (tx as unknown as Record<string, any>)[entity.delegate];
  if (entity.softDelete) {
    await model.updateMany({ where: { id: entityId }, data: { deletedAt: new Date(), updatedAt: new Date() } });
  } else {
    await model.deleteMany({ where: { id: entityId } });
  }
}

export type DesktopConflictResolution = "keep-local" | "use-cloud" | "discard-local";

/** The local edits the cloud refused, with both versions for review. */
export async function listDesktopConflicts(workspaceId: string): Promise<DesktopConflict[]> {
  const rows = await prismaUnscoped.syncConflict.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => {
    const entity = SYNC_ENTITIES.find((candidate) => candidate.type === row.entityType);
    return {
      entityType: row.entityType,
      entityId: row.entityId,
      label: entity?.label ?? row.entityType,
      operation: row.operation,
      error: row.error,
      baseVersion: row.baseVersion,
      serverVersion: row.serverVersion,
      serverDeleted: row.serverDeleted,
      reason: row.reason,
      createdAt: row.createdAt.toISOString(),
      local: parseStoredJson(row.payload),
      server: parseStoredJson(row.serverRow),
    };
  });
}

/**
 * Settles one refused change. `keep-local` restores the desktop's version and
 * re-pushes it against the current cloud version; `use-cloud` restores the cloud
 * row on this computer; `discard-local` drops the local change and accepts
 * whatever the cloud has, removing the local copy when it has nothing. Either
 * way the queued change is removed only now.
 */
export async function resolveDesktopConflict(input: {
  workspaceId: string;
  entityType: string;
  entityId: string;
  resolution: DesktopConflictResolution;
}): Promise<DesktopSyncStatus> {
  if (!desktopMode()) throw new HttpError(404, "Desktop sync is only available in the desktop application.");
  if (
    input.resolution !== "keep-local" &&
    input.resolution !== "use-cloud" &&
    input.resolution !== "discard-local"
  ) {
    throw new HttpError(400, "Choose whether to keep the local change, use the cloud version, or discard it.");
  }
  const link = await loadLink(input.workspaceId);
  if (!link) throw new HttpError(404, "This desktop is not linked to a cloud workspace.");
  const where = {
    workspaceId_entityType_entityId: {
      workspaceId: input.workspaceId,
      entityType: input.entityType,
      entityId: input.entityId,
    },
  };
  const conflict = await prismaUnscoped.syncConflict.findUnique({ where });
  if (!conflict) return desktopStatus(input.workspaceId);
  const entity = entityMeta(conflict.entityType);
  if (entity.type === "user") throw new HttpError(400, "User records are never pushed from a desktop.");
  const local = parseStoredJson(conflict.payload);
  const server = parseStoredJson(conflict.serverRow);
  const version = normalizeVersion(conflict.serverVersion);

  await prismaUnscoped.$transaction(async (tx) => {
    const before = (await tx.syncState.findUnique({ where: { workspaceId: input.workspaceId } }))?.lastSeq ?? 0;
    if (input.resolution === "keep-local") {
      if (conflict.operation === "delete") {
        await applyLocalDeletion(tx, entity, conflict.entityId);
      } else if (local) {
        await applyLocalEdit(tx, input.workspaceId, entity, conflict.entityId, local);
      }
      // Rebase on the cloud version the change was refused against, so a third
      // edit made since then still raises a new conflict instead of winning.
      await saveBaseVersion(tx, input.workspaceId, conflict.entityType, conflict.entityId, version);
    } else {
      // Discarding accepts whatever the cloud has. A deleted record has no row
      // to restore, and a rejected change the cloud never accepted has nothing
      // to keep, so both remove the local copy.
      const removeLocal =
        conflict.serverDeleted || (input.resolution === "discard-local" && !server);
      if (removeLocal) {
        await applyLocalDeletion(tx, entity, conflict.entityId);
      } else if (server) {
        await applyCloudChange(
          tx,
          input.workspaceId,
          {
            seq: 0,
            entityType: conflict.entityType,
            entityId: conflict.entityId,
            operation: "upsert",
            payload: server,
          },
          link.userMap,
        );
      }
      // A deleted record has no version to compare against, so the next local
      // edit is checked against the tombstone instead of a stale row.
      await saveBaseVersion(
        tx,
        input.workspaceId,
        conflict.entityType,
        conflict.entityId,
        removeLocal ? null : version,
      );
      // Restoring the cloud row is not a local edit; do not echo it back.
      await tx.syncChange.deleteMany({ where: { workspaceId: input.workspaceId, seq: { gt: before } } });
    }
    await tx.syncConflict.delete({ where });
  });

  // Resolving a conflict is what usually supplies a missing dependency, so the
  // other refused changes referencing it are retried without waiting for the
  // retry delay.
  await syncDesktopNow(input.workspaceId, { forceRetry: true }).catch(() => undefined);
  return desktopStatus(input.workspaceId);
}

/**
 * Re-sends dependency rejections, which usually fail only because the record
 * they point at had not reached the cloud yet. A conflict is retried once the
 * delay since its last attempt has passed, and only for a bounded window after
 * it was created, so a permanently broken reference waits for the user instead
 * of retrying forever. A user action can ask for a retry immediately, because
 * resolving another conflict is what usually supplies the missing record.
 */
async function retryDependencyConflicts(link: Link, force = false): Promise<void> {
  const now = Date.now();
  const conflicts = await prismaUnscoped.syncConflict.findMany({
    where: {
      workspaceId: link.localWorkspaceId,
      reason: "dependency",
      // A forced pass follows a user action, so the delay and window must not
      // stand in its way.
      ...(force
        ? {}
        : {
            createdAt: { gte: new Date(now - DEPENDENCY_RETRY_WINDOW_MS) },
            updatedAt: { lte: new Date(now - DEPENDENCY_RETRY_DELAY_MS) },
          }),
    },
    orderBy: { createdAt: "asc" },
  });
  const entries = conflicts.flatMap((conflict) => {
      const entity = SYNC_ENTITIES.find((candidate) => candidate.type === conflict.entityType);
      if (!entity) return [];
      const payload = parseStoredJson(conflict.payload);
      if (conflict.operation !== "delete" && !payload) return [];
      return [
        {
          conflict,
          operation: {
            opId: `retry_${crypto.randomUUID()}`,
            entityType: conflict.entityType,
            entityId: conflict.entityId,
            operation: conflict.operation === "delete" ? ("delete" as const) : ("upsert" as const),
            payload: pushPayload(entity, payload, link),
            baseVersion: conflict.baseVersion,
          },
        },
      ];
    });
  if (!entries.length) return;

  const response = await cloudJson<PushResponse>(link, "/sync/push", {
    method: "POST",
    body: JSON.stringify({
      clientId: link.clientId,
      platform: "desktop",
      operations: entries.map(({ operation }) => operation),
    }),
  });
  const resultById = new Map(response.results.map((result) => [result.opId, result]));
  await prismaUnscoped.$transaction(async (tx) => {
    for (const { conflict, operation } of entries) {
      const where = {
        workspaceId_entityType_entityId: {
          workspaceId: link.localWorkspaceId,
          entityType: conflict.entityType,
          entityId: conflict.entityId,
        },
      };
      const result = resultById.get(operation.opId);
      if (result?.status === "applied") {
        await saveBaseVersion(
          tx,
          link.localWorkspaceId,
          conflict.entityType,
          conflict.entityId,
          operation.operation === "delete" ? null : normalizeVersion(result.serverVersion),
        );
        await tx.syncConflict.delete({ where });
        continue;
      }
      // A retry that now sees a real version conflict becomes one the user can
      // resolve; anything else stays queued for a later retry.
      await tx.syncConflict.update({
        where,
        data: {
          reason: result?.reason ?? "conflict",
          error: result?.error ?? conflict.error,
          serverVersion: result?.serverVersion ?? conflict.serverVersion,
          serverRow: result?.serverRow ? JSON.stringify(result.serverRow) : conflict.serverRow,
        },
      });
    }
  });
}

async function syncOnceInternal(
  workspaceId: string,
  options: { forceRetry?: boolean } = {},
): Promise<Link> {
  let link = await loadLink(workspaceId);
  if (!link) throw new HttpError(404, "This desktop is not linked to a cloud workspace.");
  if (!link.bootstrapped) {
    link = await bootstrap(link);
    await saveLink(link);
  } else if (!link.versionsSeeded) {
    link = await seedBaseVersions(link);
  }
  link = await push(link);
  // The retry gate lives in the query: a refusal created by this pass is too
  // recent to be retried, and a user action asks for one immediately.
  await retryDependencyConflicts(link, options.forceRetry === true);
  link = await pull(link);
  const next = {
    ...link,
    online: true,
    lastSyncAt: new Date().toISOString(),
    // Keep a push conflict/rejection visible until the next successful push.
    lastError: link.lastError,
  };
  await saveLink(next);
  return next;
}

const running = new Map<string, Promise<Link>>();

/** Runs one push-then-pull pass. Concurrent callers share the in-flight pass. */
export function syncDesktopNow(
  workspaceId: string,
  options: { forceRetry?: boolean } = {},
): Promise<Link> {
  const existing = running.get(workspaceId);
  if (existing) {
    // A forced pass must not be swallowed by one already in flight: follow it.
    return options.forceRetry
      ? existing.catch(() => undefined).then(() => syncDesktopNow(workspaceId, options))
      : existing;
  }
  const task = syncOnceInternal(workspaceId, options)
    .catch(async (error) => {
      const link = await loadLink(workspaceId).catch(() => null);
      if (link) {
        await saveLink({
          ...link,
          online: false,
          lastError: errorMessage(error),
        }).catch(() => undefined);
      }
      throw error;
    })
    .finally(() => running.delete(workspaceId));
  running.set(workspaceId, task);
  return task;
}

export async function linkDesktop(input: {
  workspaceId: string;
  userId: string;
  cloudUrl: unknown;
  token: unknown;
  adoptLocal?: boolean;
}): Promise<DesktopSyncStatus> {
  if (!desktopMode()) throw new HttpError(404, "Desktop sync is only available in the desktop application.");
  if (typeof input.token !== "string" || !input.token.trim().startsWith("mk_")) {
    throw new HttpError(400, "Paste a Moonlight workspace API key.");
  }
  const cloudUrl = normalizeCloudUrl(input.cloudUrl);
  const existing = await loadLink(input.workspaceId);
  if (existing) throw new HttpError(409, "This desktop is already linked. Disconnect it before linking another workspace.");
  const localRecords = await localRecordCount(input.workspaceId);
  const history = localRecords > 0 ? await loadLinkHistory(input.workspaceId) : null;
  if (localRecords > 0 && input.adoptLocal !== true && !history) {
    throw new HttpError(
      409,
      "This desktop has local records. Confirm that they should be uploaded to a new, empty cloud workspace before connecting.",
      "DESKTOP_LOCAL_DATA",
    );
  }

  const probe = {
    version: 1 as const,
    cloudUrl,
    cloudWorkspaceId: "",
    cloudUserId: "",
    localWorkspaceId: input.workspaceId,
    localUserId: input.userId,
    clientId: `desktop_${crypto.randomUUID()}`,
    token: input.token.trim(),
    cursorSeq: 0,
    lastPushedSeq: 0,
    bootstrapped: false,
    lastSyncAt: null,
    lastError: null,
    online: false,
    userMap: {},
    userAliases: {},
  };
  const status = await cloudJson<CloudStatus>(
    probe,
    `/sync/status?clientId=${encodeURIComponent(probe.clientId)}&platform=desktop`,
  );
  if (!status.workspaceId || !status.userId) {
    throw new HttpError(502, "The cloud instance did not identify a workspace and user for this key.");
  }
  const link: Link = {
    ...probe,
    cloudWorkspaceId: status.workspaceId,
    cloudUserId: status.userId,
    userMap: { [status.userId]: input.userId },
  };

  const resumesSameWorkspace =
    history?.bootstrapped === true &&
    history.cloudWorkspaceId === status.workspaceId &&
    history.cloudUserId === status.userId &&
    history.cloudUrl === cloudUrl;
  if (!resumesSameWorkspace && localRecords > 0 && input.adoptLocal !== true) {
    throw new HttpError(
      409,
      "This desktop has local records. Confirm that they should be uploaded to a new, empty cloud workspace before connecting.",
      "DESKTOP_LOCAL_DATA",
    );
  }
  if (resumesSameWorkspace && history) {
    const resumed: Link = {
      ...history,
      token: input.token.trim(),
      localUserId: input.userId,
      online: false,
      lastError: null,
    };
    await saveLink(resumed);
    try {
      await syncDesktopNow(input.workspaceId);
      return desktopStatus(input.workspaceId);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, errorMessage(error));
    }
  }

  if (localRecords > 0) {
    // Local accounts do not have cloud passwords. Preserve their ownership by
    // assigning records to the cloud API-key owner; the cloud account can
    // invite real users later.
    const localUsers = await prismaUnscoped.user.findMany({
      where: { workspaceId: input.workspaceId },
      select: { id: true },
    });
    for (const user of localUsers) {
      if (user.id !== input.userId) link.userAliases[user.id] = status.userId;
    }
    try {
      await adoptLocalWorkspace(link);
      return desktopStatus(input.workspaceId);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, errorMessage(error));
    }
  }

  if (localRecords === 0) await clearPendingAdoption(input.workspaceId);
  await saveLink(link);
  try {
    await syncDesktopNow(input.workspaceId);
    return desktopStatus(input.workspaceId);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, errorMessage(error));
  }
}

const ADOPTION_ORDER = [
  "team",
  "company",
  "contact",
  "product",
  "customField",
  "emailTemplate",
  "taskQueue",
  "deal",
  "ticket",
  "task",
  "activity",
];

const CLOUD_EMPTY_CHECKS = [
  "team",
  "company",
  "contact",
  "deal",
  "ticket",
  "taskQueue",
  "task",
  "activity",
  "product",
  "customField",
  "emailTemplate",
  "quote",
  "invoice",
  "creditNote",
  "payment",
];

type StageTarget = { stageId: string; pipelineId: string };

type SnapshotRecord = { entityId: string; payload: Record<string, unknown> };

function plainRow(row: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
}

async function fetchSnapshotRecords(link: Link, entityType: string): Promise<SnapshotRecord[]> {
  const records: SnapshotRecord[] = [];
  let after: string | null = null;
  for (;;) {
    const suffix: string = after ? `&after=${encodeURIComponent(after)}` : "";
    const page: SnapshotPage = await cloudJson<SnapshotPage>(
      link,
      `/sync/snapshot?entity=${encodeURIComponent(entityType)}&limit=1000${suffix}`,
    );
    records.push(...page.records);
    if (!page.hasMore || !page.nextAfter) return records;
    after = page.nextAfter;
  }
}

async function assertCloudWorkspaceEmpty(link: Link): Promise<void> {
  for (const type of CLOUD_EMPTY_CHECKS) {
    const page = await cloudJson<SnapshotPage>(link, `/sync/snapshot?entity=${encodeURIComponent(type)}&limit=1`);
    if (page.records.length > 0) {
      throw new HttpError(
        409,
        "The cloud workspace already contains CRM records. Connect this local desktop to a new, empty cloud workspace so the first upload cannot merge into existing data.",
        "DESKTOP_CLOUD_NOT_EMPTY",
      );
    }
  }
}

async function assertCloudOnlyFromAdoption(
  link: Link,
  expected: Map<string, Set<string>>,
): Promise<void> {
  for (const type of CLOUD_EMPTY_CHECKS) {
    const allowed = expected.get(type) ?? new Set<string>();
    const records = await fetchSnapshotRecords(link, type);
    if (records.some((record) => !allowed.has(record.entityId))) {
      throw new HttpError(
        409,
        "The cloud workspace contains records that are not part of this desktop's unfinished upload. Use a new, empty cloud workspace for the first connection.",
        "DESKTOP_CLOUD_NOT_EMPTY",
      );
    }
  }
}

async function cloudStageTargets(
  link: Link,
): Promise<{ targets: Map<string, StageTarget>; cloudPipelineIds: Set<string> }> {
  const [cloudStages, cloudPipelines, localPipelines, localStages] = await Promise.all([
    fetchSnapshotRecords(link, "pipelineStage"),
    fetchSnapshotRecords(link, "pipeline"),
    prismaUnscoped.pipeline.findMany({
      where: { workspaceId: link.localWorkspaceId },
      select: { id: true, objectType: true },
    }),
    prismaUnscoped.pipelineStage.findMany({
      where: { pipeline: { workspaceId: link.localWorkspaceId } },
      select: { id: true, name: true, pipelineId: true },
    }),
  ]);

  const cloudPipelineById = new Map(cloudPipelines.map((pipeline) => [pipeline.entityId, pipeline.payload]));
  const cloudStageByKey = new Map<string, StageTarget>();
  let fallback: StageTarget | null = null;
  for (const stage of cloudStages) {
    const pipelineId = String(stage.payload.pipelineId ?? "");
    if (!pipelineId) continue;
    const target = { stageId: stage.entityId, pipelineId };
    const pipeline = cloudPipelineById.get(pipelineId);
    if (pipeline?.isDefault === true && !fallback) fallback = target;
    const key = `${String(pipeline?.objectType ?? "deal")}:${String(stage.payload.name ?? "").trim().toLowerCase()}`;
    if (!cloudStageByKey.has(key)) cloudStageByKey.set(key, target);
  }
  if (!fallback) fallback = cloudStages[0] ? { stageId: cloudStages[0].entityId, pipelineId: String(cloudStages[0].payload.pipelineId ?? "") } : null;
  if (!fallback) {
    throw new HttpError(
      409,
      "The cloud workspace has no deal pipeline stages. Create a default pipeline in the cloud workspace, then try again.",
      "DESKTOP_CLOUD_NOT_READY",
    );
  }

  const localPipelineById = new Map(localPipelines.map((pipeline) => [pipeline.id, pipeline]));
  const targets = new Map<string, StageTarget>();
  for (const stage of localStages) {
    const pipeline = localPipelineById.get(stage.pipelineId);
    const key = `${pipeline?.objectType ?? "deal"}:${stage.name.trim().toLowerCase()}`;
    targets.set(stage.id, cloudStageByKey.get(key) ?? fallback);
  }
  return { targets, cloudPipelineIds: new Set(cloudPipelines.map((pipeline) => pipeline.entityId)) };
}

async function removeDuplicateLocalPipelines(workspaceId: string, cloudPipelineIds: Set<string>): Promise<void> {
  const cloud = await prismaUnscoped.pipeline.findMany({
    where: { workspaceId, id: { in: [...cloudPipelineIds] } },
    select: { id: true, name: true, objectType: true },
  });
  const cloudKeys = new Set(cloud.map((pipeline) => `${pipeline.objectType}:${pipeline.name.trim().toLowerCase()}`));
  const local = await prismaUnscoped.pipeline.findMany({
    where: { workspaceId },
    select: { id: true, name: true, objectType: true },
  });
  for (const pipeline of local) {
    if (cloudPipelineIds.has(pipeline.id)) continue;
    const key = `${pipeline.objectType}:${pipeline.name.trim().toLowerCase()}`;
    if (!cloudKeys.has(key)) continue;
    const deals = await prismaUnscoped.deal.count({ where: { workspaceId, pipelineId: pipeline.id } });
    if (deals === 0) await prismaUnscoped.pipeline.delete({ where: { id: pipeline.id } });
  }
}

function adoptionOpId(type: string, entityId: string, payload: Record<string, unknown>): string {
  const revision = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
  return `adopt:${type}:${entityId}:${revision}`;
}

async function adoptionOperations(
  link: Link,
  stageTargets: Map<string, StageTarget>,
): Promise<{ operations: SyncPushOperation[]; ids: Record<string, string[]> }> {
  const operations: SyncPushOperation[] = [];
  const ids: Record<string, string[]> = {};
  for (const type of ADOPTION_ORDER) {
    const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
    if (!entity) continue;
    const model = (prismaUnscoped as unknown as Record<string, any>)[entity.delegate];
    const rows = (await model.findMany({
      where: { workspaceId: link.localWorkspaceId },
      orderBy: { id: "asc" },
    })) as Record<string, unknown>[];
    ids[type] = rows.filter((row) => !row.deletedAt).map((row) => String(row.id));
    for (const row of rows) {
      if (row.deletedAt) continue;
      const payload = plainRow(row);
      delete payload.workspaceId;
      delete payload.baseVersion;
      for (const key of USER_REF_FIELDS) {
        if (typeof payload[key] === "string") payload[key] = link.cloudUserId;
      }
      if (entity.type === "deal") {
        const target = stageTargets.get(String(row.stageId ?? ""));
        if (!target) {
          throw new HttpError(
            409,
            `The deal "${String(row.name ?? row.id)}" uses a pipeline stage that could not be matched to the cloud workspace.`,
            "DESKTOP_ADOPTION_FAILED",
          );
        }
        payload.stageId = target.stageId;
        payload.pipelineId = target.pipelineId;
      }
      operations.push({
        opId: adoptionOpId(entity.type, String(row.id), payload),
        entityType: entity.type,
        entityId: String(row.id),
        operation: "upsert",
        payload,
      });
    }
  }
  return { operations, ids };
}

function mergeAdoptionBaseline(
  previous: Record<string, string[]>,
  current: Record<string, string[]>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [type, values] of Object.entries({ ...previous, ...current })) {
    merged[type] = [...new Set([...(previous[type] ?? []), ...values])];
  }
  return merged;
}

function adoptionExpectedIds(
  baseline: Record<string, string[]>,
  current: Record<string, string[]>,
): Map<string, Set<string>> {
  const expected = new Map<string, Set<string>>();
  for (const [type, values] of Object.entries({ ...baseline, ...current })) {
    expected.set(type, new Set([...(baseline[type] ?? []), ...values]));
  }
  return expected;
}

async function adoptLocalWorkspace(link: Link): Promise<Link> {
  const pending = await loadPendingAdoption(link.localWorkspaceId);
  const resume = pending && adoptionMatchesLink(pending, link) ? pending : null;
  if (!resume) await assertCloudWorkspaceEmpty(link);
  const { targets: stageTargets, cloudPipelineIds } = await cloudStageTargets(link);
  const { operations, ids } = await adoptionOperations(link, stageTargets);
  const baseline = resume ? mergeAdoptionBaseline(resume.baseline, ids) : ids;
  if (resume) await assertCloudOnlyFromAdoption(link, adoptionExpectedIds(baseline, ids));
  const adoptionLink: Link = {
    ...link,
    clientId: resume ? resume.clientId : `desktop_adopt_${crypto.randomUUID()}`,
  };
  await savePendingAdoption({
    version: 1,
    cloudUrl: adoptionLink.cloudUrl,
    cloudWorkspaceId: adoptionLink.cloudWorkspaceId,
    cloudUserId: adoptionLink.cloudUserId,
    localWorkspaceId: adoptionLink.localWorkspaceId,
    clientId: adoptionLink.clientId,
    startedAt: resume ? resume.startedAt : new Date().toISOString(),
    baseline,
  });
  for (let index = 0; index < operations.length; index += PUSH_BATCH_SIZE) {
    const batch = operations.slice(index, index + PUSH_BATCH_SIZE);
    const response = await cloudJson<PushResponse>(adoptionLink, "/sync/push", {
      method: "POST",
      body: JSON.stringify({ clientId: adoptionLink.clientId, platform: "desktop", operations: batch }),
    });
    const failure = response.results.find((result) => result.status !== "applied");
    if (failure) {
      throw new HttpError(
        409,
        `The cloud workspace rejected a local ${failure.entityType} record: ${failure.error ?? "unknown error"}. Correct the record on the desktop, then retry the upload. Records already accepted will not be uploaded twice.`,
        "DESKTOP_ADOPTION_FAILED",
      );
    }
  }
  let adopted = await bootstrap(adoptionLink, true);
  await removeDuplicateLocalPipelines(adopted.localWorkspaceId, cloudPipelineIds).catch(() => undefined);
  // Cleanup is local housekeeping, not a user edit to push back to the cloud.
  await prismaUnscoped.syncChange.deleteMany({ where: { workspaceId: adopted.localWorkspaceId } });
  adopted = { ...adopted, lastPushedSeq: await localHead(adopted.localWorkspaceId) };
  await saveLink(adopted);
  // The link is already durable; a stale progress row must not turn success into a failure.
  await clearPendingAdoption(adopted.localWorkspaceId).catch(() => undefined);
  return adopted;
}

let workerStarted = false;
let streaming = false;

async function streamLoop(): Promise<void> {
  if (streaming || !desktopMode()) return;
  streaming = true;
  while (desktopMode()) {
    const link = await loadLink().catch(() => null);
    if (!link?.bootstrapped) {
      await sleep(STREAM_RECONNECT_MS);
      continue;
    }
    try {
      const response = await fetch(
        `${link.cloudUrl}/api/sync/stream?since=${link.cursorSeq}&clientId=${encodeURIComponent(link.clientId)}&platform=desktop`,
        { headers: cloudHeaders(link), redirect: "error" },
      );
      if (!response.ok || !response.body) throw new Error(`cloud stream returned ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.includes("event: change") || buffer.includes("event: ready")) {
          void syncDesktopNow(link.localWorkspaceId).catch(() => undefined);
        }
        if (buffer.length > 64_000) buffer = buffer.slice(-32_000);
      }
    } catch {
      /* reconnect below */
    }
    await sleep(STREAM_RECONNECT_MS);
  }
  streaming = false;
}

export function startDesktopBridgeWorker(): void {
  if (workerStarted || !desktopMode()) return;
  workerStarted = true;
  const timer = setInterval(() => {
    void loadLink()
      .then((link) => (link ? syncDesktopNow(link.localWorkspaceId) : null))
      .catch(() => undefined);
  }, WORKER_INTERVAL_MS);
  timer.unref?.();
  void streamLoop();
}
