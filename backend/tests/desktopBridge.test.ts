import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer } from "./helpers";
import {
  clearDesktopLink,
  desktopStatus,
  linkDesktop,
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
      return Response.json({
        watermarkSeq: 12,
        serverSeq: 12,
        entityType: type,
        records: cloudData[type] ?? [],
        nextAfter: null,
        hasMore: false,
      });
    }
    if (url.pathname === "/api/sync/changes") {
      return Response.json({
        changes: cloudChanges,
        nextCursor: 12 + cloudChanges.length,
        hasMore: false,
        serverSeq: 12 + cloudChanges.length,
        retentionFloorSeq: 0,
      });
    }
    if (url.pathname === "/api/sync/push" && request.method === "POST") {
      const body = (await request.json()) as { operations?: Record<string, unknown>[] };
      pushBodies.push({ operations: body.operations ?? [] });
      return Response.json({
        results: (body.operations ?? []).map((operation) => ({
          opId: String(operation.opId),
          entityType: String(operation.entityType),
          entityId: String(operation.entityId),
          status: "applied",
          seq: 13,
          serverVersion: "2026-01-01T00:00:01.000Z",
          serverRow: null,
        })),
        newCursor: 13,
      });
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
    cloudChanges = [
      {
        seq: 13,
        entityType: "contact",
        entityId: "cloud-contact",
        operation: "upsert",
        payload: {
          id: "cloud-contact",
          workspaceId: cloudWorkspaceId,
          firstName: "Cloud",
          lastName: "Changed",
          email: `cloud.contact.${Date.now()}@example.com`,
          city: "London",
          lifecycleStage: "Lead",
          leadStatus: "New",
          ownerId: cloudUserId,
          companyId: "cloud-company",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:02.000Z",
        },
      },
    ];
    await syncDesktopNow(localWorkspaceId);
    const contact = await prismaUnscoped.contact.findUnique({ where: { id: "cloud-contact" } });
    expect(contact?.lastName).toBe("Changed");
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId: localWorkspaceId } })).toBe(0);
  });

  it("reports offline status when the cloud is unreachable", async () => {
    cloud.stop(true);
    await expect(syncDesktopNow(localWorkspaceId)).rejects.toThrow();
    const status = await desktopStatus(localWorkspaceId);
    expect(status.online).toBe(false);
    expect(status.lastError).toBeTruthy();
  });
});
