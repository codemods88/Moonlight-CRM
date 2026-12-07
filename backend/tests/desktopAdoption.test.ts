import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { createDefaultPipeline } from "../src/lib/workspaceDefaults";
import { clearDesktopLink, desktopStatus, linkDesktop } from "../src/services/desktopBridge";
import { SYNC_ENTITIES } from "../src/services/sync";
import { getTestServer } from "./helpers";

const cloudWorkspaceId = "cloud-adoption-workspace";
const cloudUserId = "cloud-adoption-owner";
const cloudPipelineId = "cloud-adoption-pipeline";
const cloudStageId = "cloud-adoption-stage-new";
const localEmail = `adopt.${Date.now()}@example.com`;
const cloudReceipts = new Map<string, Record<string, unknown>>();
let writes = 0;
let failAfterWrites: number | null = null;
const cloudRows: Record<string, Record<string, Record<string, unknown>>> = {
  user: {
    [cloudUserId]: {
      id: cloudUserId,
      workspaceId: cloudWorkspaceId,
      name: "Cloud Owner",
      email: localEmail,
      emailVerified: true,
      role: "super_admin",
      dataScope: "workspace",
    },
  },
  pipeline: {
    [cloudPipelineId]: {
      id: cloudPipelineId,
      workspaceId: cloudWorkspaceId,
      name: "Sales pipeline",
      objectType: "deal",
      isDefault: true,
    },
  },
  pipelineStage: {
    [cloudStageId]: {
      id: cloudStageId,
      pipelineId: cloudPipelineId,
      name: "New",
      probability: 10,
      order: 1,
    },
    "cloud-adoption-stage-qualified": {
      id: "cloud-adoption-stage-qualified",
      pipelineId: cloudPipelineId,
      name: "Qualified",
      probability: 30,
      order: 2,
    },
  },
};

const cloud = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") || request.headers.get("authorization") !== "Bearer mk_adoption_test") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    if (url.pathname === "/api/sync/status") {
      return Response.json({
        workspaceId: cloudWorkspaceId,
        userId: cloudUserId,
        serverSeq: 20,
        retentionFloorSeq: 0,
        minSupportedCursor: 0,
      });
    }
    if (url.pathname === "/api/sync/snapshot" && !url.searchParams.get("entity")) {
      return Response.json({
        watermarkSeq: 20,
        serverSeq: 20,
        entities: SYNC_ENTITIES.map(({ type, label }) => ({ type, label })),
      });
    }
    if (url.pathname === "/api/sync/snapshot") {
      const type = url.searchParams.get("entity") ?? "";
      const records = Object.entries(cloudRows[type] ?? {}).map(([entityId, payload]) => ({
        entityId,
        payload,
      }));
      return Response.json({
        watermarkSeq: 20,
        serverSeq: 20,
        entityType: type,
        records,
        nextAfter: null,
        hasMore: false,
      });
    }
    if (url.pathname === "/api/sync/changes") {
      return Response.json({
        changes: [],
        nextCursor: 20,
        hasMore: false,
        serverSeq: 20,
        retentionFloorSeq: 0,
      });
    }
    if (url.pathname === "/api/sync/push" && request.method === "POST") {
      const body = (await request.json()) as {
        clientId?: string;
        operations?: { opId: string; entityType: string; entityId: string; payload: Record<string, unknown> }[];
      };
      const results: Record<string, unknown>[] = [];
      let appliedHere = 0;
      for (const operation of body.operations ?? []) {
        const receiptKey = `${body.clientId ?? ""}:${operation.opId}`;
        const existingReceipt = cloudReceipts.get(receiptKey);
        if (existingReceipt) {
          results.push(existingReceipt);
          continue;
        }
        if (failAfterWrites !== null && appliedHere >= failAfterWrites) {
          failAfterWrites = null;
          return Response.json({ error: "Simulated connection loss" }, { status: 502 });
        }
        cloudRows[operation.entityType] ??= {};
        const payload = { ...operation.payload, id: operation.entityId };
        cloudRows[operation.entityType][operation.entityId] = payload;
        const result = {
          opId: operation.opId,
          entityType: operation.entityType,
          entityId: operation.entityId,
          status: "applied",
          seq: 21,
          serverVersion: "2026-01-01T00:00:01.000Z",
          serverRow: payload,
        };
        cloudReceipts.set(receiptKey, result);
        writes += 1;
        appliedHere += 1;
        results.push(result);
      }
      return Response.json({ results, newCursor: 21 });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  },
});

let workspaceId = "";
let userId = "";
let localStageId = "";
let localPipelineId = "";
let companyId = "";
let contactId = "";
let dealId = "";

beforeAll(async () => {
  await getTestServer();
  const workspace = await prismaUnscoped.workspace.create({
    data: { name: `Adoption ${Date.now()}`, slug: `adoption-${Date.now()}` },
  });
  const user = await prismaUnscoped.user.create({
    data: {
      workspaceId: workspace.id,
      name: "Local Owner",
      email: localEmail,
      role: "super_admin",
      dataScope: "workspace",
    },
  });
  await prismaUnscoped.$transaction((tx) => createDefaultPipeline(tx, workspace.id));
  const pipeline = await prismaUnscoped.pipeline.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  const stage = await prismaUnscoped.pipelineStage.findFirstOrThrow({
    where: { pipelineId: pipeline.id, name: "New" },
  });
  const company = await prismaUnscoped.company.create({
    data: {
      workspaceId: workspace.id,
      name: "Local Company",
      domain: "local.example",
      industry: "Software",
      city: "Leeds",
      ownerId: user.id,
    },
  });
  const contact = await prismaUnscoped.contact.create({
    data: {
      workspaceId: workspace.id,
      firstName: "Local",
      lastName: "Contact",
      email: `local.contact.${Date.now()}@example.com`,
      city: "Leeds",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: user.id,
      companyId: company.id,
    },
  });
  const deal = await prismaUnscoped.deal.create({
    data: {
      workspaceId: workspace.id,
      name: "Local Deal",
      amount: 12000,
      pipelineId: pipeline.id,
      stageId: stage.id,
      closeDate: new Date("2026-12-31T00:00:00.000Z"),
      priority: "medium",
      ownerId: user.id,
      primaryContactId: contact.id,
      companyId: company.id,
    },
  });
  workspaceId = workspace.id;
  userId = user.id;
  localStageId = stage.id;
  localPipelineId = pipeline.id;
  companyId = company.id;
  contactId = contact.id;
  dealId = deal.id;
});

afterAll(async () => {
  await clearDesktopLink(workspaceId).catch(() => undefined);
  await prismaUnscoped.workspace.delete({ where: { id: workspaceId } }).catch(() => undefined);
  cloud.stop(true);
});

describe("desktop local workspace adoption", () => {
  it("requires confirmation before uploading local records", async () => {
    process.env.DESKTOP_MODE = "1";
    await expect(
      linkDesktop({
        workspaceId,
        userId,
        cloudUrl: `http://127.0.0.1:${cloud.port}`,
        token: "mk_adoption_test",
      }),
    ).rejects.toMatchObject({ status: 409, errorCode: "DESKTOP_LOCAL_DATA" });
    expect(await prismaUnscoped.contact.count({ where: { workspaceId } })).toBe(1);
  });

  it("resumes a partially uploaded adoption without duplicating records or blocking the retry", async () => {
    failAfterWrites = 2;
    await expect(
      linkDesktop({
        workspaceId,
        userId,
        cloudUrl: `http://127.0.0.1:${cloud.port}`,
        token: "mk_adoption_test",
        adoptLocal: true,
      }),
    ).rejects.toMatchObject({ status: 502 });

    expect(cloudRows.company?.[companyId]).toBeDefined();
    expect(cloudRows.contact?.[contactId]).toBeDefined();
    expect(cloudRows.deal?.[dealId]).toBeUndefined();
    const partial = await desktopStatus(workspaceId);
    expect(partial.linked).toBe(false);
    expect(partial.adoptionPending).toBe(true);
    expect(await prismaUnscoped.contact.findUnique({ where: { id: contactId } })).toBeTruthy();

    cloudRows.contact["foreign-contact"] = { id: "foreign-contact", workspaceId: cloudWorkspaceId, firstName: "Foreign" };
    await expect(
      linkDesktop({
        workspaceId,
        userId,
        cloudUrl: `http://127.0.0.1:${cloud.port}`,
        token: "mk_adoption_test",
        adoptLocal: true,
      }),
    ).rejects.toMatchObject({ status: 409, errorCode: "DESKTOP_CLOUD_NOT_EMPTY" });
    delete cloudRows.contact["foreign-contact"];

    const status = await linkDesktop({
      workspaceId,
      userId,
      cloudUrl: `http://127.0.0.1:${cloud.port}`,
      token: "mk_adoption_test",
      adoptLocal: true,
    });

    expect(status.linked).toBe(true);
    expect(status.adoptionPending).toBe(false);
    expect(writes).toBe(3);
    expect(cloudRows.company?.[companyId]).toBeDefined();
    expect(cloudRows.contact?.[contactId]).toBeDefined();
    expect(cloudRows.deal?.[dealId]).toBeDefined();
    expect(status.localRecords).toBeGreaterThanOrEqual(2);
    expect(cloudRows.contact[contactId]).toMatchObject({ firstName: "Local", ownerId: cloudUserId });
    expect(cloudRows.deal[dealId]).toMatchObject({
      stageId: cloudStageId,
      pipelineId: cloudPipelineId,
      ownerId: cloudUserId,
    });

    const localContact = await prismaUnscoped.contact.findUnique({ where: { id: contactId } });
    expect(localContact?.firstName).toBe("Local");
    const localDeal = await prismaUnscoped.deal.findUnique({ where: { id: dealId } });
    expect(localDeal?.stageId).toBe(cloudStageId);
    expect(localDeal?.stageId).not.toBe(localStageId);
    expect(localDeal?.pipelineId).toBe(cloudPipelineId);
    expect(localDeal?.pipelineId).not.toBe(localPipelineId);
    const pipelines = await prismaUnscoped.pipeline.findMany({
      where: { workspaceId, name: "Sales pipeline" },
    });
    expect(pipelines).toHaveLength(1);
    expect(await desktopStatus(workspaceId).then((value) => value.pending)).toBe(0);
  });

  it("reconnects to the same cloud workspace after a disconnect", async () => {
    await clearDesktopLink(workspaceId);
    expect(await desktopStatus(workspaceId).then((value) => value.linked)).toBe(false);
    const status = await linkDesktop({
      workspaceId,
      userId,
      cloudUrl: `http://127.0.0.1:${cloud.port}`,
      token: "mk_adoption_test",
    });
    expect(status.linked).toBe(true);
    expect(await prismaUnscoped.contact.count({ where: { id: contactId } })).toBe(1);
  });
});
