import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { generateApiKey } from "../src/lib/apiKeys";
import { prismaUnscoped } from "../src/lib/prisma";
import { createDefaultPipeline } from "../src/lib/workspaceDefaults";
import { clearDesktopLink, desktopStatus, linkDesktop } from "../src/services/desktopBridge";
import { getTestServer } from "./helpers";

setDefaultTimeout(180_000);
const root = join(import.meta.dir, "..", "..");
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const isPostgres = (process.env.DATABASE_PROVIDER ?? "").startsWith("postgres");
let cloudDir = "";
let cloudPrisma: PrismaClient | null = null;
let cloudProcess: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;
let cloudUrl = "";
let localWorkspaceId = "";
let localUserId = "";
let cloudWorkspaceId = "";
let cloudUserId = "";
let cloudPipelineId = "";
let cloudStageId = "";
let localPipelineId = "";
let localStageId = "";
let companyId = "";
let contactId = "";
let dealId = "";

async function startCloudServer(dbPath: string): Promise<{ url: string; process: Bun.Subprocess<"ignore", "pipe", "pipe"> }> {
  const proc = Bun.spawn([process.execPath, "backend/src/index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: `file:${dbPath}`,
      DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "development",
      API_HOST: "127.0.0.1",
      API_PORT: "0",
      BETTER_AUTH_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: `${suffix}-${Math.random().toString(36).slice(2)}-cloud-secret`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let port = 0;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    output += decoder.decode(value, { stream: true });
    const match = output.match(/listening on http:\/\/[^:\s]+:(\d+)/);
    if (match) {
      port = Number(match[1]);
      break;
    }
  }
  if (!port) {
    proc.kill("SIGTERM");
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`The real cloud server did not start. ${output} ${stderr}`);
  }
  // Keep draining the server log so its stdout buffer cannot fill during the test.
  void (async () => {
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
  })();
  return { url: `http://127.0.0.1:${port}`, process: proc };
}

async function createApiKey(workspaceId: string, userId: string): Promise<string> {
  if (!cloudPrisma) throw new Error("The cloud database is not ready.");
  const generated = generateApiKey();
  await cloudPrisma.apiKey.create({
    data: {
      workspaceId,
      name: `Adoption test ${generated.prefix}`,
      prefix: generated.prefix,
      secretHash: generated.secretHash,
      scopes: JSON.stringify(["records.read", "records.write"]),
      userId,
      createdById: userId,
    },
  });
  return generated.token;
}

beforeAll(async () => {
  if (isPostgres) return;
  const localServer = await getTestServer();
  process.env.DESKTOP_MODE = "1";
  cloudDir = mkdtempSync(join(tmpdir(), "moonlight-cloud-adoption-"));
  const cloudDbPath = join(cloudDir, "cloud.db");
  // Clone the migrated schema before adding local rows so cloud record ids
  // cannot collide with the local desktop's ids.
  copyFileSync(localServer.dbPath, cloudDbPath);

  const local = await prismaUnscoped.workspace.create({
    data: { name: `Local adoption ${suffix}`, slug: `local-adoption-${suffix}` },
  });
  const localUser = await prismaUnscoped.user.create({
    data: {
      workspaceId: local.id,
      name: "Local Owner",
      email: `local.adoption.${suffix}@example.com`,
      role: "super_admin",
      dataScope: "workspace",
    },
  });
  await prismaUnscoped.$transaction((tx) => createDefaultPipeline(tx, local.id));
  const localPipeline = await prismaUnscoped.pipeline.findFirstOrThrow({
    where: { workspaceId: local.id },
  });
  const localStage = await prismaUnscoped.pipelineStage.findFirstOrThrow({
    where: { pipelineId: localPipeline.id, name: "New" },
  });
  const company = await prismaUnscoped.company.create({
    data: {
      workspaceId: local.id,
      name: "Real Local Company",
      domain: `real-local-${suffix}.example`,
      industry: "Software",
      city: "Leeds",
      ownerId: localUser.id,
    },
  });
  const contact = await prismaUnscoped.contact.create({
    data: {
      workspaceId: local.id,
      firstName: "Real",
      lastName: "Contact",
      email: `real.contact.${suffix}@example.com`,
      city: "Leeds",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: localUser.id,
      companyId: company.id,
    },
  });
  const deal = await prismaUnscoped.deal.create({
    data: {
      workspaceId: local.id,
      name: "Real Local Deal",
      amount: 18000,
      pipelineId: localPipeline.id,
      stageId: localStage.id,
      closeDate: new Date("2027-01-31T00:00:00.000Z"),
      priority: "high",
      ownerId: localUser.id,
      primaryContactId: contact.id,
      companyId: company.id,
    },
  });

  cloudPrisma = new PrismaClient({ datasourceUrl: `file:${cloudDbPath}` });

  const cloud = await cloudPrisma.workspace.create({
    data: { name: `Cloud adoption ${suffix}`, slug: `cloud-adoption-${suffix}` },
  });
  const cloudUser = await cloudPrisma.user.create({
    data: {
      workspaceId: cloud.id,
      name: "Cloud Owner",
      email: `cloud.owner.${suffix}@example.com`,
      role: "super_admin",
      dataScope: "workspace",
    },
  });
  await cloudPrisma.$transaction((tx) => createDefaultPipeline(tx, cloud.id));
  const cloudPipeline = await cloudPrisma.pipeline.findFirstOrThrow({
    where: { workspaceId: cloud.id },
  });
  const cloudStage = await cloudPrisma.pipelineStage.findFirstOrThrow({
    where: { pipelineId: cloudPipeline.id, name: "New" },
  });

  const started = await startCloudServer(cloudDbPath);
  cloudUrl = started.url;
  cloudProcess = started.process;
  localWorkspaceId = local.id;
  localUserId = localUser.id;
  localPipelineId = localPipeline.id;
  localStageId = localStage.id;
  companyId = company.id;
  contactId = contact.id;
  dealId = deal.id;
  cloudWorkspaceId = cloud.id;
  cloudUserId = cloudUser.id;
  cloudPipelineId = cloudPipeline.id;
  cloudStageId = cloudStage.id;
});

afterAll(async () => {
  if (isPostgres) return;
  await clearDesktopLink(localWorkspaceId).catch(() => undefined);
  await prismaUnscoped.workspace.delete({ where: { id: localWorkspaceId } }).catch(() => undefined);
  cloudProcess?.kill("SIGTERM");
  await cloudProcess?.exited.catch(() => undefined);
  await cloudPrisma?.$disconnect().catch(() => undefined);
  if (cloudDir) rmSync(cloudDir, { recursive: true, force: true });
});

describe("desktop adoption against a real cloud workspace", () => {
  it.skipIf(isPostgres)("uploads records, maps stages and reconnects through the real sync API", async () => {
    if (!cloudPrisma) throw new Error("The cloud database is not ready.");
    const token = await createApiKey(cloudWorkspaceId, cloudUserId);
    const status = await linkDesktop({
      workspaceId: localWorkspaceId,
      userId: localUserId,
      cloudUrl,
      token,
      adoptLocal: true,
    });

    expect(status.linked).toBe(true);
    expect(status.adoptionPending).toBe(false);
    expect(status.pending).toBe(0);
    expect(status.localRecords).toBeGreaterThanOrEqual(3);

    const cloudCompany = await cloudPrisma.company.findFirstOrThrow({
      where: { workspaceId: cloudWorkspaceId },
    });
    expect(cloudCompany.ownerId).toBe(cloudUserId);
    const cloudContact = await cloudPrisma.contact.findFirstOrThrow({
      where: { workspaceId: cloudWorkspaceId },
    });
    expect(cloudContact.id).toBe(contactId);
    expect(cloudContact.ownerId).toBe(cloudUserId);
    expect(cloudContact.companyId).toBe(companyId);
    const cloudDeal = await cloudPrisma.deal.findFirstOrThrow({
      where: { workspaceId: cloudWorkspaceId },
    });
    expect(cloudDeal.id).toBe(dealId);
    expect(cloudDeal.ownerId).toBe(cloudUserId);
    expect(cloudDeal.primaryContactId).toBe(contactId);
    expect(cloudDeal.pipelineId).toBe(cloudPipelineId);
    expect(cloudDeal.stageId).toBe(cloudStageId);

    const localContact = await prismaUnscoped.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(localContact.firstName).toBe("Real");
    const localDeal = await prismaUnscoped.deal.findUniqueOrThrow({ where: { id: dealId } });
    expect(localDeal.pipelineId).toBe(cloudPipelineId);
    expect(localDeal.pipelineId).not.toBe(localPipelineId);
    expect(localDeal.stageId).toBe(cloudStageId);
    expect(localDeal.stageId).not.toBe(localStageId);
    expect(
      await prismaUnscoped.pipeline.count({ where: { workspaceId: localWorkspaceId, name: "Sales pipeline" } }),
    ).toBe(1);

    await clearDesktopLink(localWorkspaceId);
    expect((await desktopStatus(localWorkspaceId)).linked).toBe(false);

    const nextToken = await createApiKey(cloudWorkspaceId, cloudUserId);
    await prismaUnscoped.contact.update({
      where: { id: contactId },
      data: { firstName: "Reconnected" },
    });
    expect((await desktopStatus(localWorkspaceId)).pending).toBeGreaterThan(0);
    const reconnected = await linkDesktop({
      workspaceId: localWorkspaceId,
      userId: localUserId,
      cloudUrl,
      token: nextToken,
    });
    expect(reconnected.linked).toBe(true);
    expect(reconnected.adoptionPending).toBe(false);
    expect(reconnected.lastError).toBeNull();

    const cloudContactAfter = await cloudPrisma.contact.findFirstOrThrow({
      where: { workspaceId: cloudWorkspaceId },
    });
    expect(cloudContactAfter.id).toBe(contactId);
    expect(cloudContactAfter.firstName).toBe("Reconnected");
    expect(cloudContactAfter.ownerId).toBe(cloudUserId);
    expect(await cloudPrisma.contact.count({ where: { workspaceId: cloudWorkspaceId } })).toBe(1);
    expect(await cloudPrisma.deal.count({ where: { workspaceId: cloudWorkspaceId } })).toBe(1);
    expect(await prismaUnscoped.contact.count({ where: { workspaceId: localWorkspaceId } })).toBe(1);
  });
});
