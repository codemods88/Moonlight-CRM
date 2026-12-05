import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prismaUnscoped } from "../src/lib/prisma";
import { appendAuditEntry } from "../src/services/auditChain";
import {
  auditAnchorFile,
  verifyAuditAnchors,
  writeAuditAnchorSnapshot,
} from "../src/services/auditAnchors";
import { getTestServer } from "./helpers";

const directories: string[] = [];
const original = {
  dir: process.env.AUDIT_ANCHOR_DIR,
  key: process.env.AUDIT_ANCHOR_KEY,
  scheduler: process.env.AUDIT_ANCHOR_SCHEDULER,
};
let suffix = 0;

beforeAll(async () => {
  process.env.AUDIT_ANCHOR_SCHEDULER = "off";
  await getTestServer();
});

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  if (original.dir === undefined) delete process.env.AUDIT_ANCHOR_DIR;
  else process.env.AUDIT_ANCHOR_DIR = original.dir;
  if (original.key === undefined) delete process.env.AUDIT_ANCHOR_KEY;
  else process.env.AUDIT_ANCHOR_KEY = original.key;
  if (original.scheduler === undefined) delete process.env.AUDIT_ANCHOR_SCHEDULER;
  else process.env.AUDIT_ANCHOR_SCHEDULER = original.scheduler;
});

function useAnchorDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "moonlight-anchors-"));
  directories.push(directory);
  process.env.AUDIT_ANCHOR_DIR = directory;
  process.env.AUDIT_ANCHOR_KEY = "audit-anchor-test-key-0123456789abcdef";
  return directory;
}

async function makeWorkspace(label: string) {
  return prismaUnscoped.workspace.create({
    data: { name: `Anchor ${label}`, slug: `anchor-${label}-${Date.now().toString(36)}-${suffix++}` },
  });
}

async function append(workspaceId: string, index: number) {
  return appendAuditEntry({
    workspaceId,
    actorId: null,
    action: "test.audit_anchor",
    entityType: "test",
    entityId: String(index),
    summary: `Anchor entry ${index}`,
    metadata: null,
  });
}

describe("signed audit anchors", () => {
  it("writes one immutable daily file and accepts later appends", async () => {
    const directory = useAnchorDirectory();
    const workspace = await makeWorkspace("daily");
    await append(workspace.id, 0);
    await append(workspace.id, 1);

    const written = await writeAuditAnchorSnapshot({ date: "2026-12-01" });
    expect(written.skipped).toBe(false);
    expect(existsSync(auditAnchorFile("2026-12-01", directory))).toBe(true);

    const verified = await verifyAuditAnchors();
    expect(verified.ok).toBe(true);
    expect(verified.entries).toBeGreaterThan(0);
    expect(verified.failures).toEqual([]);

    // The chain may grow after the daily observation; the anchored prefix is
    // still valid, so verification must not report a false positive.
    await append(workspace.id, 2);
    expect((await verifyAuditAnchors()).ok).toBe(true);

    const second = await writeAuditAnchorSnapshot({ date: "2026-12-01" });
    expect(second.skipped).toBe(true);
  });

  it("detects an edited entry at the anchored sequence", async () => {
    const workspace = await makeWorkspace("tamper");
    await append(workspace.id, 0);
    await append(workspace.id, 1);
    await writeAuditAnchorSnapshot({ date: "2026-12-02" });

    const first = await prismaUnscoped.auditLog.findFirstOrThrow({
      where: { workspaceId: workspace.id, sequence: 1 },
      select: { id: true },
    });
    await prismaUnscoped.auditLog.update({
      where: { id: first.id },
      data: { summary: "Rewritten after the anchor was signed" },
    });

    const result = await verifyAuditAnchors();
    expect(result.ok).toBe(false);
    expect(
      result.failures.some(
        (failure) => failure.chainId === workspace.id && /hash|anchored|prefix/i.test(failure.reason),
      ),
    ).toBe(true);
  });

  it("rejects a rewritten anchor file", async () => {
    const directory = useAnchorDirectory();
    const workspace = await makeWorkspace("signature");
    await append(workspace.id, 0);
    await writeAuditAnchorSnapshot({ date: "2026-12-03" });

    const path = auditAnchorFile("2026-12-03", directory);
    const batch = JSON.parse(readFileSync(path, "utf8")) as {
      entries: { chainId: string; headHash: string }[];
    };
    const entry = batch.entries.find((item) => item.chainId === workspace.id);
    expect(entry).toBeTruthy();
    entry!.headHash = "0".repeat(64);
    writeFileSync(path, `${JSON.stringify(batch, null, 2)}\n`);

    const result = await verifyAuditAnchors();
    expect(result.ok).toBe(false);
    expect(result.failures.some((failure) => /signature/i.test(failure.reason))).toBe(true);
  });
});
