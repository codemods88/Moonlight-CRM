import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer } from "./helpers";
import {
  clearDesktopLink,
  desktopStatus,
  linkDesktop,
  listDesktopConflicts,
  resolveDesktopConflict,
  syncDesktopNow,
} from "../src/services/desktopBridge";

type SnapshotRecord = { entityId: string; payload: Record<string, unknown> };

const cloudWorkspaceId = "cloud-desktop-workspace";
const cloudUserId = "cloud-desktop-owner";
const cloudTeammateId = "cloud-desktop-teammate";
const localEmail = `desktop.${Date.now()}@example.com`;
const pushBodies: { operations: Record<string, unknown>[] }[] = [];
let localWorkspaceId = "";
let localUserId = "";
let cloudChanges: Record<string, unknown>[] = [];
let conflictServerVersion: string | null = null;

const cloudData: Record<string, SnapshotRecord[]> = {
  user: [
    {
      entityId: cloudUserId,
      payload: {
        id: cloudUserId,
        workspaceId: cloudWorkspaceId,
        name: "Cloud Owner",
        email: localEmail,
        emailVerified: true,
        role: "super_admin",
        dataScope: "workspace",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    {
      entityId: cloudTeammateId,
      payload: {
        id: cloudTeammateId,
        workspaceId: cloudWorkspaceId,
        name: "Cloud Teammate",
        email: `desktop.teammate.${Date.now()}@example.com`,
        emailVerified: true,
        role: "member",
        dataScope: "workspace",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
  team: [
    {
      entityId: "cloud-team",
      payload: {
        id: "cloud-team",
        workspaceId: cloudWorkspaceId,
        name: "Cloud Team",
        leadId: cloudTeammateId,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
  pipeline: [
    {
      entityId: "cloud-pipeline",
      payload: {
        id: "cloud-pipeline",
        workspaceId: cloudWorkspaceId,
        name: "Sales",
        objectType: "deal",
        isDefault: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
  pipelineStage: [
    {
      entityId: "cloud-stage",
      payload: {
        id: "cloud-stage",
        pipelineId: "cloud-pipeline",
        name: "Qualified",
        probability: 50,
        order: 1,
        isClosedWon: false,
        isClosedLost: false,
      },
    },
  ],
  company: [
    {
      entityId: "cloud-company",
      payload: {
        id: "cloud-company",
        workspaceId: cloudWorkspaceId,
        name: "Cloud Company",
        domain: "cloud.example",
        industry: "Software",
        city: "London",
        ownerId: cloudUserId,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
  contact: [
    {
      entityId: "cloud-contact",
      payload: {
        id: "cloud-contact",
        workspaceId: cloudWorkspaceId,
        firstName: "Cloud",
        lastName: "Contact",
        email: `cloud.contact.${Date.now()}@example.com`,
        city: "London",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: cloudUserId,
        companyId: "cloud-company",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ],
};

// The mock cloud tracks versions like the real sync API so a stale push is a
// conflict, and can advance a row without telling the desktop about it.
const versions = new Map<string, string>();
const serverRows = new Map<string, Record<string, unknown>>();
let cloudClock = Date.parse("2026-01-01T00:00:03.000Z");

function stateKey(entityType: string, entityId: string): string {
  return `${entityType}:${entityId}`;
}

for (const [type, records] of Object.entries(cloudData)) {
  for (const record of records) {
    serverRows.set(stateKey(type, record.entityId), record.payload);
    if (typeof record.payload.updatedAt === "string") {
      versions.set(stateKey(type, record.entityId), record.payload.updatedAt);
    }
  }
}

/** Simulates another device editing the cloud copy without a pull arriving. */
function advanceCloud(entityType: string, entityId: string, patch: Record<string, unknown>) {
  cloudClock += 1000;
  const updatedAt = new Date(cloudClock).toISOString();
  const next = { ...(serverRows.get(stateKey(entityType, entityId)) ?? {}), ...patch, updatedAt };
  serverRows.set(stateKey(entityType, entityId), next);
  versions.set(stateKey(entityType, entityId), updatedAt);
  return next;
}

/** Simulates another device deleting the cloud copy. */
function removeFromCloud(entityType: string, entityId: string) {
  serverRows.delete(stateKey(entityType, entityId));
  versions.delete(stateKey(entityType, entityId));
}

/** Refuses the next push of a record the way the real sync API would. */
const rejections = new Map<
  string,
  {
    status: "rejected" | "conflict";
    reason?: string;
    error: string;
    withServerRow?: boolean;
    remaining: number;
  }
>();
function rejectNext(
  entityType: string,
  entityId: string,
  rejection: {
    status: "rejected" | "conflict";
    reason?: string;
    error: string;
    /** Like the real API, a refused update returns the existing cloud row. */
    withServerRow?: boolean;
  },
  times = 1,
) {
  rejections.set(stateKey(entityType, entityId), { ...rejection, remaining: times });
}

const cloud = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") || request.headers.get("authorization") !== "Bearer mk_desktop_test") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    if (url.pathname === "/api/sync/status") {
      return Response.json({
        workspaceId: cloudWorkspaceId,
        userId: cloudUserId,
        serverSeq: 12,
        retentionFloorSeq: 0,
        minSupportedCursor: 0,
      });
    }
    if (url.pathname === "/api/sync/snapshot" && !url.searchParams.get("entity")) {
      return Response.json({
        watermarkSeq: 12,
        serverSeq: 12,
        entities: Object.keys(cloudData).map((type) => ({ type, label: type })),
      });
    }
    if (url.pathname === "/api/sync/snapshot") {
      const type = url.searchParams.get("entity") ?? "";
      const records = [...serverRows.entries()]
        .filter(([key]) => key.startsWith(`${type}:`))
        .map(([key, payload]) => ({ entityId: key.slice(type.length + 1), payload }));
      return Response.json({
        watermarkSeq: 12,
        serverSeq: 12,
        entityType: type,
        records,
        nextAfter: null,
        hasMore: false,
      });
    }
    if (url.pathname === "/api/sync/changes") {
      const since = Number(url.searchParams.get("since") ?? "0");
      const changes = cloudChanges.filter((change) => Number(change.seq) > since);
      const last = changes.length ? Number(changes[changes.length - 1].seq) : since;
      return Response.json({
        changes,
        nextCursor: last,
        hasMore: false,
        serverSeq: Math.max(12, last),
        retentionFloorSeq: 0,
      });
    }
    if (url.pathname === "/api/sync/push" && request.method === "POST") {
      const body = (await request.json()) as { operations?: Record<string, unknown>[] };
      pushBodies.push({ operations: body.operations ?? [] });
      const results = (body.operations ?? []).map((operation) => {
        const entityType = String(operation.entityType);
        const entityId = String(operation.entityId);
        const key = stateKey(entityType, entityId);
        const base = typeof operation.baseVersion === "string" ? operation.baseVersion : null;
        const current = versions.get(key) ?? null;
        const scripted = rejections.get(key);
        if (scripted && scripted.remaining > 0) {
          scripted.remaining -= 1;
          return {
            opId: String(operation.opId),
            entityType,
            entityId,
            status: scripted.status,
            seq: 14,
            serverVersion: scripted.withServerRow ? (current ?? null) : null,
            serverRow: scripted.withServerRow ? (serverRows.get(key) ?? null) : null,
            reason: scripted.reason,
            error: scripted.error,
          };
        }
        if (base && current && base !== current) {
          return {
            opId: String(operation.opId),
            entityType,
            entityId,
            status: "conflict",
            seq: 14,
            serverVersion: current,
            serverRow: serverRows.get(key) ?? null,
            error: "The record was updated on another device after this desktop last synced it.",
          };
        }
        // Like the real sync API, a soft-deleted record is a tombstone: an
        // ordinary upsert is refused, while an explicit restore (deletedAt
        // cleared on the version the desktop saw) brings the record back.
        const row = serverRows.get(key);
        const tombstone = Boolean(row && row.deletedAt);
        const deletedAt = (operation.payload as Record<string, unknown> | undefined)?.deletedAt;
        if (tombstone && !(deletedAt === null && base !== null && base === current)) {
          return {
            opId: String(operation.opId),
            entityType,
            entityId,
            status: "conflict",
            seq: 14,
            serverVersion: current,
            serverRow: row ?? null,
            error: "The record was deleted on another device. Restore it explicitly to overwrite the tombstone.",
          };
        }
        if (operation.operation === "delete") {
          versions.delete(key);
          serverRows.delete(key);
          return { opId: String(operation.opId), entityType, entityId, status: "applied", seq: 14, serverVersion: null, serverRow: null };
        }
        cloudClock += 1000;
        const saved = {
          ...((operation.payload as Record<string, unknown> | undefined) ?? {}),
          updatedAt: new Date(cloudClock).toISOString(),
        };
        versions.set(key, String(saved.updatedAt));
        serverRows.set(key, saved);
        return {
          opId: String(operation.opId),
          entityType,
          entityId,
          status: "applied",
          seq: 14,
          serverVersion: String(saved.updatedAt),
          serverRow: saved,
        };
      });
      return Response.json({ results, newCursor: 14 });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  },
});

beforeAll(async () => {
  await getTestServer();
  const workspace = await prismaUnscoped.workspace.create({
    data: { name: `Desktop Bridge ${Date.now()}`, slug: `desktop-bridge-${Date.now()}` },
  });
  const user = await prismaUnscoped.user.create({
    data: {
      workspaceId: workspace.id,
      name: "Desktop Owner",
      email: localEmail,
      role: "super_admin",
      dataScope: "workspace",
    },
  });
  localWorkspaceId = workspace.id;
  localUserId = user.id;
});

afterAll(async () => {
  await clearDesktopLink(localWorkspaceId).catch(() => undefined);
  await prismaUnscoped.workspace.delete({ where: { id: localWorkspaceId } }).catch(() => undefined);
  cloud.stop(true);
});

describe("desktop cloud bridge", () => {
  it("links, imports users, records, stages and the pipeline snapshot", async () => {
    process.env.DESKTOP_MODE = "1";
    const status = await linkDesktop({
      workspaceId: localWorkspaceId,
      userId: localUserId,
      cloudUrl: `http://127.0.0.1:${cloud.port}`,
      token: "mk_desktop_test",
    });

    expect(status.linked).toBe(true);
    expect(status.online).toBe(true);
    const stored = await prismaUnscoped.appSetting.findUnique({
      where: { workspaceId_key: { workspaceId: localWorkspaceId, key: "desktop.cloudLink" } },
    });
    expect(stored?.value).toContain("tokenCiphertext");
    expect(stored?.value).not.toContain("mk_desktop_test");

    const contacts = await prismaUnscoped.contact.findMany({ where: { workspaceId: localWorkspaceId } });
    expect(contacts).toHaveLength(1);
    expect(contacts[0].firstName).toBe("Cloud");
    expect(contacts[0].ownerId).toBe(localUserId);

    expect(await prismaUnscoped.pipelineStage.count({ where: { pipelineId: "cloud-pipeline" } })).toBe(1);
    expect((await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } }))).toBe(0);
  });

  it("pushes local changes with a stable operation id and maps the local user to the cloud user", async () => {
    pushBodies.length = 0;
    await prismaUnscoped.contact.create({
      data: {
        workspaceId: localWorkspaceId,
        firstName: "Local",
        lastName: "Edit",
        email: `local.edit.${Date.now()}@example.com`,
        city: "Leeds",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    expect(pushBodies.length).toBe(1);
    const operation = pushBodies[0].operations[0];
    expect(operation.operation).toBe("upsert");
    expect(operation.payload).toMatchObject({ ownerId: cloudUserId });
    expect((operation.payload as Record<string, unknown>).workspaceId).toBeUndefined();
    expect(await desktopStatus(localWorkspaceId).then((value) => value.pending)).toBe(0);
  });

  it("applies a cloud change without adding it back to the local outbox", async () => {
    const changed = advanceCloud("contact", "cloud-contact", { lastName: "Changed" });
    cloudChanges = [
      {
        seq: 13,
        entityType: "contact",
        entityId: "cloud-contact",
        operation: "upsert",
        payload: changed,
      },
    ];
    await syncDesktopNow(localWorkspaceId);
    const contact = await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } });
    expect(contact?.lastName).toBe("Changed");
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("sends the applied cloud version as the base for the next local edit", async () => {
    pushBodies.length = 0;
    await prismaUnscoped.contact.update({ where: { id: "cloud-contact" }, data: { city: "Bristol" } });
    const knownVersion = versions.get("contact:cloud-contact");
    await syncDesktopNow(localWorkspaceId);
    const pushed = pushBodies.flatMap((body) => body.operations).filter((operation) => operation.entityId === "cloud-contact");
    expect(pushed).toHaveLength(1);
    expect(pushed[0].baseVersion).toBe(knownVersion);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("keeps a local edit the cloud changed at the same time instead of overwriting it", async () => {
    pushBodies.length = 0;
    await prismaUnscoped.contact.update({ where: { id: "cloud-contact" }, data: { city: "Offline edit" } });
    // Another device edits the same contact before this desktop pushes, and the
    // change is waiting in the cloud journal when this desktop pulls.
    const cloudEdit = advanceCloud("contact", "cloud-contact", { city: "Cloud edit" });
    cloudChanges = [
      { seq: 15, entityType: "contact", entityId: "cloud-contact", operation: "upsert", payload: cloudEdit },
    ];

    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ entityType: "contact", entityId: "cloud-contact", operation: "upsert" });
    expect(conflicts[0].local?.city).toBe("Offline edit");
    expect(conflicts[0].server?.city).toBe("Cloud edit");
    conflictServerVersion = conflicts[0].serverVersion;

    // The refused change is queued for review, not silently deleted.
    const status = await desktopStatus(localWorkspaceId);
    expect(status.conflicts).toBe(1);
    expect(status.pending).toBe(0);
    expect(status.lastError).toContain("kept on this computer");

    // The local row still holds the desktop's edit; the cloud keeps its own.
    expect((await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } }))?.city).toBe("Offline edit");
    expect(serverRows.get("contact:cloud-contact")?.city).toBe("Cloud edit");
  });

  it("refreshes a queued conflict when the cloud changes again before it is resolved", async () => {
    const newer = advanceCloud("contact", "cloud-contact", { city: "Cloud edit again" });
    cloudChanges = [
      { seq: 16, entityType: "contact", entityId: "cloud-contact", operation: "upsert", payload: newer },
    ];

    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    // The queued conflict points at the newest cloud copy, not the one this
    // desktop already replaced, so choosing it cannot restore a stale row.
    expect(conflicts[0].server?.city).toBe("Cloud edit again");
    expect(conflicts[0].serverVersion).toBe(String(newer.updatedAt));
    conflictServerVersion = conflicts[0].serverVersion;

    // The desktop's own edit is still the local copy until the user chooses.
    expect(conflicts[0].local?.city).toBe("Offline edit");
    expect((await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } }))?.city).toBe("Offline edit");
    expect(serverRows.get("contact:cloud-contact")?.city).toBe("Cloud edit again");
  });

  it("re-pushes a kept local version against the current cloud version", async () => {
    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId: "cloud-contact",
      resolution: "keep-local",
    });

    expect(status.conflicts).toBe(0);
    const pushed = pushBodies.flatMap((body) => body.operations).filter((operation) => operation.entityId === "cloud-contact");
    expect(pushed).toHaveLength(1);
    expect(pushed[0].baseVersion).toBe(conflictServerVersion);
    expect(serverRows.get("contact:cloud-contact")?.city).toBe("Offline edit");
    expect((await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } }))?.city).toBe("Offline edit");
  });

  it("replaces the local copy when the cloud version is chosen", async () => {
    await prismaUnscoped.contact.update({ where: { id: "cloud-contact" }, data: { city: "Second local edit" } });
    advanceCloud("contact", "cloud-contact", { city: "Second cloud edit" });
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId: "cloud-contact",
      resolution: "use-cloud",
    });

    expect(status.conflicts).toBe(0);
    expect((await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } }))?.city).toBe("Second cloud edit");
    // Adopting the cloud row must not be echoed back as a local edit.
    expect(pushBodies.flatMap((body) => body.operations).filter((operation) => operation.entityId === "cloud-contact")).toHaveLength(0);
  });

  it("seeds base versions for a link created before conflict detection", async () => {
    const stored = await prismaUnscoped.appSetting.findUnique({
      where: { workspaceId_key: { workspaceId: localWorkspaceId, key: "desktop.cloudLink" } },
    });
    const link = JSON.parse(stored!.value) as Record<string, unknown>;
    delete link.versionsSeeded;
    await prismaUnscoped.appSetting.update({
      where: { workspaceId_key: { workspaceId: localWorkspaceId, key: "desktop.cloudLink" } },
      data: { value: JSON.stringify(link) },
    });
    await prismaUnscoped.syncBaseVersion.deleteMany({ where: { workspaceId: localWorkspaceId } });

    await syncDesktopNow(localWorkspaceId);

    const seeded = await prismaUnscoped.syncBaseVersion.findUnique({
      where: {
        workspaceId_entityType_entityId: {
          workspaceId: localWorkspaceId,
          entityType: "contact",
          entityId: "cloud-contact",
        },
      },
    });
    expect(seeded?.version).toBe(versions.get("contact:cloud-contact")!);
  });

  it("removes the local copy when the cloud deletes a record with a queued conflict", async () => {
    await prismaUnscoped.contact.update({ where: { id: "cloud-contact" }, data: { city: "Kept locally" } });
    const changed = advanceCloud("contact", "cloud-contact", { city: "Cloud before delete" });
    cloudChanges = [
      { seq: 17, entityType: "contact", entityId: "cloud-contact", operation: "upsert", payload: changed },
    ];
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    // The other device deletes the record before this desktop resolves it.
    removeFromCloud("contact", "cloud-contact");
    cloudChanges = [
      { seq: 18, entityType: "contact", entityId: "cloud-contact", operation: "delete", payload: null },
    ];
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].serverDeleted).toBe(true);
    expect(conflicts[0].server).toBeNull();
    expect(conflicts[0].serverVersion).toBeNull();
    expect((await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } }))?.city).toBe("Kept locally");

    pushBodies.length = 0;
    await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId: "cloud-contact",
      resolution: "use-cloud",
    });

    // Contact uses soft deletes, so the local copy is removed the same way a
    // cloud delete is applied: hidden from the app, not physically dropped.
    const localAfterDelete = await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } });
    expect(localAfterDelete?.deletedAt).not.toBeNull();
    expect(
      await prismaUnscoped.contact.findFirst({
        where: { id: "cloud-contact", workspaceId: localWorkspaceId, deletedAt: null },
      }),
    ).toBeNull();
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(
      await prismaUnscoped.syncBaseVersion.findUnique({
        where: {
          workspaceId_entityType_entityId: {
            workspaceId: localWorkspaceId,
            entityType: "contact",
            entityId: "cloud-contact",
          },
        },
      }),
    ).toBeNull();
    // Removing the local copy is adopting the cloud state, not a new local delete.
    expect(pushBodies.flatMap((body) => body.operations)).toHaveLength(0);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("re-creates a cloud-deleted record when the local version is kept", async () => {
    const entityId = "keep-local-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Keep",
        lastName: "Local",
        email: `keep.local.${Date.now()}@example.com`,
        city: "Original",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Original");

    await prismaUnscoped.contact.update({ where: { id: entityId }, data: { city: "Local edit to keep" } });
    const cloudEdit = advanceCloud("contact", entityId, { city: "Cloud edit" });
    cloudChanges = [
      { seq: 19, entityType: "contact", entityId, operation: "upsert", payload: cloudEdit },
    ];
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    // The other device deletes the record before this desktop resolves it.
    removeFromCloud("contact", entityId);
    cloudChanges = [
      { seq: 20, entityType: "contact", entityId, operation: "delete", payload: null },
    ];
    await syncDesktopNow(localWorkspaceId);
    expect((await listDesktopConflicts(localWorkspaceId))[0].serverDeleted).toBe(true);

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId,
      resolution: "keep-local",
    });

    expect(status.conflicts).toBe(0);
    // Keeping the local copy must put the record back in the cloud instead of
    // leaving it deleted there.
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Local edit to keep");
    expect(versions.get(`contact:${entityId}`)).toBeTruthy();
    const pushed = pushBodies
      .flatMap((body) => body.operations)
      .filter((operation) => operation.entityId === entityId);
    expect(pushed).toHaveLength(1);
    // The cloud version the change was based on was the delete, so there is
    // nothing to rebase on.
    expect(pushed[0].baseVersion).toBeUndefined();
    const local = await prismaUnscoped.contact.findUnique({ where: { id: entityId } });
    expect(local?.city).toBe("Local edit to keep");
    expect(local?.deletedAt).toBeNull();
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("re-creates a record whose deletion arrives as an update with deletedAt set", async () => {
    const entityId = "soft-deleted-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Soft",
        lastName: "Deleted",
        email: `soft.deleted.${Date.now()}@example.com`,
        city: "Original",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    expect(serverRows.get(`contact:${entityId}`)?.deletedAt).toBeNull();

    await prismaUnscoped.contact.update({ where: { id: entityId }, data: { city: "Local edit survives" } });
    const cloudEdit = advanceCloud("contact", entityId, { city: "Cloud edit before delete" });
    cloudChanges = [
      { seq: 21, entityType: "contact", entityId, operation: "upsert", payload: cloudEdit },
    ];
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    // The production shape of a soft delete: the cloud journals the updated
    // row with deletedAt set instead of a bare delete operation.
    const tombstone = advanceCloud("contact", entityId, { deletedAt: "2026-01-02T00:00:00.000Z" });
    cloudChanges = [
      { seq: 22, entityType: "contact", entityId, operation: "upsert", payload: tombstone },
    ];
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    // The update is treated as a deletion, but the conflict keeps the
    // tombstone's version so the local copy can be restored on top of it.
    expect(conflicts[0].serverDeleted).toBe(true);
    expect(conflicts[0].server).toBeNull();
    expect(conflicts[0].serverVersion).toBe(String(tombstone.updatedAt));
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.city).toBe("Local edit survives");

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId,
      resolution: "keep-local",
    });

    expect(status.conflicts).toBe(0);
    // The restore must land on the cloud as an active row again, not stay a
    // tombstone or be refused as a stale update.
    const recreated = serverRows.get(`contact:${entityId}`);
    expect(recreated?.city).toBe("Local edit survives");
    expect(recreated?.deletedAt).toBeNull();
    expect(versions.get(`contact:${entityId}`)).toBeTruthy();
    const pushed = pushBodies
      .flatMap((body) => body.operations)
      .filter((operation) => operation.entityId === entityId);
    expect(pushed).toHaveLength(1);
    // Explicit restore: the tombstone is the base and deletedAt is cleared.
    expect(pushed[0].baseVersion).toBe(String(tombstone.updatedAt));
    expect(pushed[0].payload).toMatchObject({ deletedAt: null });
    const local = await prismaUnscoped.contact.findUnique({ where: { id: entityId } });
    expect(local?.city).toBe("Local edit survives");
    expect(local?.deletedAt).toBeNull();
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("removes the local copy when the cloud deletion arrives as an update with deletedAt set", async () => {
    const entityId = "tombstone-use-cloud-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Tombstone",
        lastName: "Use Cloud",
        email: `tombstone.use.cloud.${Date.now()}@example.com`,
        city: "Original",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Original");

    await prismaUnscoped.contact.update({ where: { id: entityId }, data: { city: "Local edit to drop" } });
    const cloudEdit = advanceCloud("contact", entityId, { city: "Cloud edit before delete" });
    cloudChanges = [
      { seq: 23, entityType: "contact", entityId, operation: "upsert", payload: cloudEdit },
    ];
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    const tombstone = advanceCloud("contact", entityId, { deletedAt: "2026-01-02T00:00:00.000Z" });
    cloudChanges = [
      { seq: 24, entityType: "contact", entityId, operation: "upsert", payload: tombstone },
    ];
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].serverDeleted).toBe(true);
    expect(conflicts[0].server).toBeNull();
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.city).toBe("Local edit to drop");

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId,
      resolution: "use-cloud",
    });

    expect(status.conflicts).toBe(0);
    // Choosing the cloud version removes the local copy instead of restoring a
    // row the cloud has already deleted.
    const localAfter = await prismaUnscoped.contact.findUnique({ where: { id: entityId } });
    expect(localAfter?.deletedAt).not.toBeNull();
    expect(
      await prismaUnscoped.contact.findFirst({
        where: { id: entityId, workspaceId: localWorkspaceId, deletedAt: null },
      }),
    ).toBeNull();
    expect(pushBodies.flatMap((body) => body.operations).filter((operation) => operation.entityId === entityId)).toHaveLength(0);
    expect(
      await prismaUnscoped.syncBaseVersion.findUnique({
        where: {
          workspaceId_entityType_entityId: {
            workspaceId: localWorkspaceId,
            entityType: "contact",
            entityId,
          },
        },
      }),
    ).toBeNull();
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("treats an offset-less PostgreSQL journal timestamp as UTC for the base version", async () => {
    const entityId = "offsetless-base-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Offsetless",
        lastName: "Base",
        email: `offsetless.base.${Date.now()}@example.com`,
        city: "Original",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    const key = `contact:${entityId}`;

    // PostgreSQL journals an updated row from `timestamp without time zone`, so
    // the change payload has no offset even though the instant is UTC.
    cloudClock += 1000;
    const instant = new Date(cloudClock).toISOString();
    const offsetless = instant.replace(/Z$/, "");
    versions.set(key, instant);
    serverRows.set(key, {
      ...(serverRows.get(key) ?? {}),
      city: "Cloud edit without offset",
      updatedAt: offsetless,
    });
    cloudChanges = [
      { seq: 25, entityType: "contact", entityId, operation: "upsert", payload: serverRows.get(key) },
    ];
    await syncDesktopNow(localWorkspaceId);

    // The stored base is the same instant the cloud reports, not a local-time
    // reading of the offset-less string.
    const base = await prismaUnscoped.syncBaseVersion.findUnique({
      where: {
        workspaceId_entityType_entityId: {
          workspaceId: localWorkspaceId,
          entityType: "contact",
          entityId,
        },
      },
    });
    expect(base?.version).toBe(instant);

    // So the next local edit is pushed against that base and applies cleanly.
    pushBodies.length = 0;
    await prismaUnscoped.contact.update({ where: { id: entityId }, data: { city: "Local edit after pull" } });
    await syncDesktopNow(localWorkspaceId);
    const pushed = pushBodies
      .flatMap((body) => body.operations)
      .filter((operation) => operation.entityId === entityId);
    expect(pushed).toHaveLength(1);
    expect(pushed[0].baseVersion).toBe(instant);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(serverRows.get(key)?.city).toBe("Local edit after pull");
  });

  it("discards a rejected local change instead of keeping it forever", async () => {
    const entityId = "rejected-validation-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Rejected",
        lastName: "Validation",
        email: `rejected.validation.${Date.now()}@example.com`,
        city: "Invalid data",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    rejectNext("contact", entityId, {
      status: "rejected",
      reason: "validation",
      error: "Contact field email must be text.",
    });
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].reason).toBe("validation");
    // A rejected create has no cloud copy to fall back to.
    expect(conflicts[0].server).toBeNull();
    expect(serverRows.has(`contact:${entityId}`)).toBe(false);

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId,
      resolution: "discard-local",
    });

    expect(status.conflicts).toBe(0);
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.deletedAt).not.toBeNull();
    // Discarding is not a local delete that should be pushed.
    expect(pushBodies.flatMap((body) => body.operations)).toHaveLength(0);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("reverts a rejected update to the cloud row when the local change is discarded", async () => {
    const entityId = "rejected-update-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Rejected",
        lastName: "Update",
        email: `rejected.update.${Date.now()}@example.com`,
        city: "Cloud city",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    const cloudVersion = versions.get(`contact:${entityId}`);
    expect(cloudVersion).toBeTruthy();
    if (!cloudVersion) throw new Error("Expected a cloud version for the contact.");

    await prismaUnscoped.contact.update({ where: { id: entityId }, data: { city: "Rejected local edit" } });
    rejectNext("contact", entityId, {
      status: "rejected",
      reason: "validation",
      error: "Contact field city must be text.",
      withServerRow: true,
    });
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].reason).toBe("validation");
    // The refused update carries both sides, so the panel can show the change.
    expect(conflicts[0].local?.city).toBe("Rejected local edit");
    expect(conflicts[0].server?.city).toBe("Cloud city");
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.city).toBe(
      "Rejected local edit",
    );

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId,
      resolution: "discard-local",
    });

    expect(status.conflicts).toBe(0);
    // Discarding restores the cloud row on this computer rather than deleting
    // the record or keeping the rejected value.
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.city).toBe("Cloud city");
    expect((await prismaUnscoped.contact.findUnique({ where: { id: entityId } }))?.deletedAt).toBeNull();
    const base = await prismaUnscoped.syncBaseVersion.findUnique({
      where: {
        workspaceId_entityType_entityId: {
          workspaceId: localWorkspaceId,
          entityType: "contact",
          entityId,
        },
      },
    });
    expect(base?.version).toBe(cloudVersion);
    // Reverting is not a local edit to push back, and the cloud row is unchanged.
    expect(pushBodies.flatMap((body) => body.operations)).toHaveLength(0);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Cloud city");
  });

  it("waits for the retry delay before resending a dependency rejection", async () => {
    const entityId = "delayed-dependency-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Waiting",
        lastName: "On dependency",
        email: `dependency.retry.${Date.now()}@example.com`,
        city: "Pending dependency",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    rejectNext("contact", entityId, {
      status: "rejected",
      reason: "dependency",
      error: "This change refers to a record that has not reached the cloud yet.",
    });
    await syncDesktopNow(localWorkspaceId);

    const conflicts = await listDesktopConflicts(localWorkspaceId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].reason).toBe("dependency");
    expect(conflicts[0].server).toBeNull();
    expect(serverRows.has(`contact:${entityId}`)).toBe(false);

    // A pass straight after the refusal must not spend the retry: the cloud has
    // had no chance to supply the missing record yet.
    pushBodies.length = 0;
    await syncDesktopNow(localWorkspaceId);
    expect(pushBodies).toHaveLength(0);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);
    expect(serverRows.has(`contact:${entityId}`)).toBe(false);

    // Once the delay has passed the next pass retries and applies the change.
    await prismaUnscoped.syncConflict.update({
      where: {
        workspaceId_entityType_entityId: {
          workspaceId: localWorkspaceId,
          entityType: "contact",
          entityId,
        },
      },
      data: { updatedAt: new Date(Date.now() - 61_000) },
    });
    await syncDesktopNow(localWorkspaceId);

    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Pending dependency");
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
    expect(
      await prismaUnscoped.syncBaseVersion.findUnique({
        where: {
          workspaceId_entityType_entityId: {
            workspaceId: localWorkspaceId,
            entityType: "contact",
            entityId,
          },
        },
      }),
    ).not.toBeNull();
  });

  it("leaves a dependency rejection alone once the retry window has passed", async () => {
    const entityId = "stale-dependency-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Stale",
        lastName: "Dependency",
        email: `stale.dependency.${Date.now()}@example.com`,
        city: "Never syncs",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    rejectNext("contact", entityId, {
      status: "rejected",
      reason: "dependency",
      error: "This change refers to a record that has not reached the cloud yet.",
    });
    await syncDesktopNow(localWorkspaceId);

    const key = {
      workspaceId_entityType_entityId: {
        workspaceId: localWorkspaceId,
        entityType: "contact",
        entityId,
      },
    };
    const longAgo = new Date(Date.now() - 31 * 60_000);
    await prismaUnscoped.syncConflict.update({
      where: key,
      data: { createdAt: longAgo, updatedAt: longAgo },
    });
    pushBodies.length = 0;
    await syncDesktopNow(localWorkspaceId);

    // Too old to retry automatically; the record waits for the user instead.
    expect(pushBodies).toHaveLength(0);
    const conflict = await prismaUnscoped.syncConflict.findUnique({ where: key });
    expect(conflict?.reason).toBe("dependency");
    expect(serverRows.has(`contact:${entityId}`)).toBe(false);

    // Leave no dependency conflict behind for the forced-retry test below.
    await prismaUnscoped.syncConflict.delete({ where: key });
  });

  it("retries a dependency rejection immediately when another conflict is resolved", async () => {
    const entityId = "forced-dependency-contact";
    await prismaUnscoped.contact.create({
      data: {
        id: entityId,
        workspaceId: localWorkspaceId,
        firstName: "Forced",
        lastName: "Dependency",
        email: `forced.dependency.${Date.now()}@example.com`,
        city: "Waiting on resolution",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    rejectNext("contact", entityId, {
      status: "rejected",
      reason: "dependency",
      error: "This change refers to a record that has not reached the cloud yet.",
    });
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);

    // A second record gets a version conflict, so resolving it is the user
    // action that should supply the missing record straight away.
    const blockingId = "forced-dependency-blocker";
    await prismaUnscoped.contact.create({
      data: {
        id: blockingId,
        workspaceId: localWorkspaceId,
        firstName: "Blocking",
        lastName: "Conflict",
        email: `forced.blocker.${Date.now()}@example.com`,
        city: "Cloud blocker",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: localUserId,
      },
    });
    await syncDesktopNow(localWorkspaceId);
    await prismaUnscoped.contact.update({ where: { id: blockingId }, data: { city: "Local blocker" } });
    advanceCloud("contact", blockingId, { city: "Cloud blocker edited" });
    await syncDesktopNow(localWorkspaceId);
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(2);

    pushBodies.length = 0;
    const status = await resolveDesktopConflict({
      workspaceId: localWorkspaceId,
      entityType: "contact",
      entityId: blockingId,
      resolution: "keep-local",
    });

    // The dependency conflict was retried inside the resolution's sync, without
    // waiting out its delay.
    expect(status.conflicts).toBe(0);
    expect(
      pushBodies
        .flatMap((body) => body.operations)
        .filter((operation) => operation.entityId === entityId),
    ).toHaveLength(1);
    expect(serverRows.get(`contact:${entityId}`)?.city).toBe("Waiting on resolution");
    expect(await prismaUnscoped.syncConflict.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("reports offline status when the cloud is unreachable", async () => {
    cloud.stop(true);
    await expect(syncDesktopNow(localWorkspaceId)).rejects.toThrow();
    const status = await desktopStatus(localWorkspaceId);
    expect(status.online).toBe(false);
    expect(status.lastError).toBeTruthy();
  });
});
