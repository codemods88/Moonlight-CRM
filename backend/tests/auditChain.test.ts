import { describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { appendAuditEntry, verifyAuditChain } from "../src/services/auditChain";
import { apiJson, login } from "./helpers";

const run = Date.now().toString(36);
let suffix = 0;

async function makeWorkspace(label: string) {
  return prismaUnscoped.workspace.create({
    data: { name: `Audit ${label}`, slug: `audit-${label}-${run}-${suffix++}` },
  });
}

async function append(workspaceId: string, index: number) {
  return appendAuditEntry({
    workspaceId,
    actorId: null,
    action: "test.audit_chain",
    entityType: "test",
    entityId: String(index),
    summary: `Chain entry ${index}`,
    metadata: JSON.stringify({ index }),
  });
}

describe("audit hash chain", () => {
  it("appends contiguous entries linked to the previous hash", async () => {
    const workspace = await makeWorkspace("link");
    await Promise.all([0, 1, 2, 3, 4].map((index) => append(workspace.id, index)));

    const rows = await prismaUnscoped.auditLog.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { sequence: "asc" },
    });
    expect(rows.map((row) => row.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(rows[0]?.prevHash).toBeNull();
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index]?.prevHash).toBe(rows[index - 1]?.hash);
    }

    const result = await verifyAuditChain(workspace.id);
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(5);
    expect(result.reason).toBeNull();
  });

  it("caps a run at the limit and resumes from the returned cursor", async () => {
    const workspace = await makeWorkspace("limit");
    for (let index = 0; index < 5; index += 1) await append(workspace.id, index);

    const first = await verifyAuditChain(workspace.id, { limit: 2 });
    expect(first.ok).toBe(true);
    expect(first.checked).toBe(2);
    expect(first.truncated).toBe(true);
    expect(first.nextSequence).toBe(2);

    const second = await verifyAuditChain(workspace.id, {
      limit: 2,
      afterSequence: first.nextSequence!,
    });
    expect(second.ok).toBe(true);
    expect(second.checked).toBe(2);
    expect(second.truncated).toBe(true);
    expect(second.nextSequence).toBe(4);

    const last = await verifyAuditChain(workspace.id, { afterSequence: second.nextSequence! });
    expect(last.ok).toBe(true);
    expect(last.checked).toBe(1);
    expect(last.truncated).toBe(false);
    expect(last.nextSequence).toBeNull();
  });

  it("detects an edited entry", async () => {
    const workspace = await makeWorkspace("tamper");
    const first = await append(workspace.id, 1);
    await append(workspace.id, 2);

    await prismaUnscoped.auditLog.update({
      where: { id: first.id },
      data: { summary: "Edited after the fact" },
    });

    const result = await verifyAuditChain(workspace.id);
    expect(result.ok).toBe(false);
    expect(result.brokenAt?.id).toBe(first.id);
    expect(result.reason).toContain("hash");
  });

  it("detects a removed tail entry", async () => {
    const workspace = await makeWorkspace("truncate");
    await append(workspace.id, 1);
    await append(workspace.id, 2);
    const last = await append(workspace.id, 3);

    await prismaUnscoped.auditLog.delete({ where: { id: last.id } });

    const result = await verifyAuditChain(workspace.id);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("head");
  });

  it("verifies through the authenticated audit endpoint", async () => {
    const session = await login("dana.whitfield@brightwavesolar.example");
    const result = await apiJson<{ ok: boolean; checked: number; legacy: number }>(
      session,
      "/api/settings/audit/verify",
    );
    expect(result.ok).toBe(true);
    expect(result.checked).toBeGreaterThan(0);
    expect(result.legacy).toBeGreaterThanOrEqual(0);
  });

  it("returns a resumable cursor when the endpoint limit is reached", async () => {
    const session = await login("dana.whitfield@brightwavesolar.example");
    const user = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: session.userId },
      select: { workspaceId: true },
    });
    if (!user.workspaceId) throw new Error("The seeded user has no workspace.");
    await append(user.workspaceId, 10_000);

    const result = await apiJson<{
      ok: boolean;
      checked: number;
      truncated: boolean;
      nextSequence: number | null;
    }>(session, "/api/settings/audit/verify?limit=1");
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.nextSequence).toBe(1);
  });
});
