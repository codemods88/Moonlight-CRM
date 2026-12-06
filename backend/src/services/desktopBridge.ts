import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { HttpError } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import { decryptWorkspaceSecret, encryptWorkspaceSecret } from "../lib/workspaceSecretsCrypto";
import { SYNC_ENTITIES, type SyncEntity } from "./sync";

/**
 * The desktop bridge is deliberately a separate local service from the cloud
 * sync API. The cloud API remains the authority; this module only imports the
 * snapshot, applies ordered journal changes, and pushes the local journal.
 */

const LINK_KEY = "desktop.cloudLink";
const SNAPSHOT_PAGE_SIZE = 250;
const CHANGE_PAGE_SIZE = 200;
const PUSH_BATCH_SIZE = 100;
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
};

type Link = Omit<StoredLink, "tokenCiphertext"> & { token: string };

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
  lastError: string | null;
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
  await prismaUnscoped.appSetting.deleteMany({ where: { workspaceId, key: LINK_KEY } });
}

async function pendingCount(link: Link): Promise<number> {
  return prismaUnscoped.syncChange.count({
    where: { workspaceId: link.localWorkspaceId, seq: { gt: link.lastPushedSeq } },
  });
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
      lastError: null,
    };
  }
  return {
    linked: true,
    cloudUrl: link.cloudUrl,
    online: link.online,
    lastSyncAt: link.lastSyncAt,
    pending: await pendingCount(link),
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

async function clearLocalRecords(workspaceId: string): Promise<void> {
  await prismaUnscoped.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON");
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
    await tx.$executeRawUnsafe("PRAGMA defer_foreign_keys = ON");
    for (const record of page.records) {
      if (entity.type === "user") {
        await importUser(tx, record.payload, workspaceId, userMap, pendingTeams);
      } else {
        await importRecord(tx, entity, record.payload, workspaceId, userMap);
      }
    }
  });
}

async function bootstrap(link: Link): Promise<Link> {
  const meta = await cloudJson<SnapshotMeta>(link, `/sync/snapshot?clientId=${encodeURIComponent(link.clientId)}&platform=desktop`);
  await clearLocalRecords(link.localWorkspaceId);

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
  if (!existing) {
    await model.create({ data: { ...data, id: change.entityId } });
  } else {
    await model.update({ where: { id: change.entityId }, data });
  }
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
        for (const change of page.changes) {
          await applyCloudChange(tx, current.localWorkspaceId, change, current.userMap);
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
      out[key] = reverse.get(value) ?? (value === link.localUserId ? link.cloudUserId : value);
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
    const operations = rows
      .map((row) => {
        const entity = SYNC_ENTITIES.find((candidate) => candidate.type === row.entityType);
        if (!entity || entity.push === false) return null;
        let payload: Record<string, unknown> | null = null;
        if (row.operation !== "delete" && row.payload) {
          try {
            payload = JSON.parse(row.payload) as Record<string, unknown>;
          } catch {
            payload = null;
          }
        }
        return {
          opId: row.id,
          entityType: row.entityType,
          entityId: row.entityId,
          operation: row.operation === "delete" ? "delete" : "upsert",
          payload: pushPayload(entity, payload, current),
        };
      })
      .filter((operation): operation is NonNullable<typeof operation> => operation !== null);
    const maxSeq = rows[rows.length - 1].seq;
    if (!operations.length) {
      current = { ...current, lastPushedSeq: maxSeq };
      await prismaUnscoped.syncChange.deleteMany({
        where: { workspaceId: current.localWorkspaceId, seq: { lte: maxSeq } },
      });
      await saveLink(current);
      continue;
    }
    const response = await cloudJson<PushResponse>(current, "/sync/push", {
      method: "POST",
      body: JSON.stringify({ clientId: current.clientId, platform: "desktop", operations }),
    });
    const failures = response.results.filter((result) => result.status !== "applied");
    current = {
      ...current,
      lastPushedSeq: maxSeq,
      lastError: failures.length
        ? failures[0].error ?? `${failures.length} local change(s) could not be pushed.`
        : null,
    };
    await prismaUnscoped.syncChange.deleteMany({
      where: { workspaceId: current.localWorkspaceId, seq: { lte: maxSeq } },
    });
    await saveLink(current);
  }
}

async function syncOnceInternal(workspaceId: string): Promise<Link> {
  let link = await loadLink(workspaceId);
  if (!link) throw new HttpError(404, "This desktop is not linked to a cloud workspace.");
  if (!link.bootstrapped) {
    link = await bootstrap(link);
    await saveLink(link);
  }
  link = await push(link);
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
export function syncDesktopNow(workspaceId: string): Promise<Link> {
  const existing = running.get(workspaceId);
  if (existing) return existing;
  const task = syncOnceInternal(workspaceId)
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
}): Promise<DesktopSyncStatus> {
  if (!desktopMode()) throw new HttpError(404, "Desktop sync is only available in the desktop application.");
  if (typeof input.token !== "string" || !input.token.trim().startsWith("mk_")) {
    throw new HttpError(400, "Paste a Moonlight workspace API key.");
  }
  const cloudUrl = normalizeCloudUrl(input.cloudUrl);
  const existing = await loadLink(input.workspaceId);
  if (existing) throw new HttpError(409, "This desktop is already linked. Disconnect it before linking another workspace.");
  await assertLocalWorkspaceEmpty(input.workspaceId);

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
  await saveLink(link);
  try {
    await syncDesktopNow(input.workspaceId);
    return desktopStatus(input.workspaceId);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, errorMessage(error));
  }
}

async function assertLocalWorkspaceEmpty(workspaceId: string): Promise<void> {
  const checkTypes = [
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
  for (const type of checkTypes) {
    const entity = SYNC_ENTITIES.find((candidate) => candidate.type === type);
    if (!entity) continue;
    const model = (prismaUnscoped as unknown as Record<string, any>)[entity.delegate];
    const count = await model.count({ where: { workspaceId } });
    if (count > 0) {
      throw new HttpError(
        409,
        "This desktop already contains CRM records. Cloud linking is available only on a fresh desktop so the initial snapshot cannot overwrite local work.",
      );
    }
  }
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
