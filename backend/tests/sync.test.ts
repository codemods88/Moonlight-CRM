import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

type Status = { serverSeq: number; retentionFloorSeq: number; minSupportedCursor: number };
type Change = {
  seq: number;
  entityType: string;
  entityId: string;
  operation: "upsert" | "delete";
  payload: Record<string, unknown> | null;
  createdAt: string;
};
type ChangePage = { changes: Change[]; nextCursor: number; hasMore: boolean; serverSeq: number };
type SnapshotMeta = {
  watermarkSeq: number;
  entities: { type: string; label: string }[];
};
type SnapshotPage = {
  watermarkSeq: number;
  entityType: string;
  records: { entityId: string; payload: Record<string, unknown> }[];
  nextAfter: string | null;
  hasMore: boolean;
};
type PushResult = {
  results: {
    opId: string;
    status: "applied" | "conflict" | "rejected";
    seq: number | null;
    serverVersion?: string | null;
    serverRow?: Record<string, unknown> | null;
    reason?: string;
    error?: string;
  }[];
  newCursor: number;
};

let dana: Session;
let workspaceId: string;

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
  const me = await apiJson<{ user: { workspaceId: string } }>(dana, "/api/me");
  workspaceId = me.user.workspaceId;
});

function contactPayload(id: string, email: string) {
  return {
    id,
    firstName: "Sync",
    lastName: "Test",
    email,
    city: "Testville",
    state: "CA",
    lifecycleStage: "Lead",
    leadStatus: "New",
    ownerId: dana.userId,
  };
}

async function createContact(): Promise<{ id: string; email: string }> {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `sync.${stamp}@example.com`;
  const body = await apiJson<{ record: { id: string } }>(dana, "/api/contacts", {
    method: "POST",
    json: {
      firstName: "Journal",
      lastName: "Contact",
      email,
      phone: "555-0100",
      city: "Testville",
      state: "CA",
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: dana.userId,
    },
  });
  return { id: body.record.id, email };
}

describe("sync journal", () => {
  it("allocates monotonic sequences and records create, update and delete tombstones", async () => {
    const before = await apiJson<Status>(dana, "/api/sync/status");
    const contact = await createContact();

    await apiJson(dana, `/api/contacts/${contact.id}`, {
      method: "PATCH",
      json: { title: "Updated during sync test" },
    });
    await apiJson(dana, `/api/contacts/${contact.id}`, { method: "DELETE" });

    const page = await apiJson<ChangePage>(
      dana,
      `/api/sync/changes?since=${before.serverSeq}&limit=100`,
    );
    const changes = page.changes.filter((change) => change.entityId === contact.id);
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(changes.map((change) => change.seq)).toEqual(changes.map((change) => change.seq).sort((a, b) => a - b));
    expect(new Set(changes.map((change) => change.seq)).size).toBe(changes.length);
    expect(changes[0].operation).toBe("upsert");
    expect(changes[0].payload?.email).toBe(contact.email);
    expect(changes.at(-1)?.operation).toBe("delete");
    expect(changes.at(-1)?.payload?.deletedAt).toBeTruthy();
  });

  it("pages a consistent snapshot without duplicating ids", async () => {
    const meta = await apiJson<SnapshotMeta>(dana, "/api/sync/snapshot");
    expect(meta.watermarkSeq).toBeGreaterThan(0);
    expect(meta.entities.some((entity) => entity.type === "contact")).toBe(true);

    const first = await apiJson<SnapshotPage>(dana, "/api/sync/snapshot?entity=contact&limit=25");
    expect(first.records.length).toBe(25);
    expect(first.hasMore).toBe(true);
    expect(first.nextAfter).toBeTruthy();
    const second = await apiJson<SnapshotPage>(
      dana,
      `/api/sync/snapshot?entity=contact&limit=25&after=${encodeURIComponent(first.nextAfter!)}`,
    );
    expect(second.records.length).toBe(25);
    const firstIds = new Set(first.records.map((row) => row.entityId));
    expect(second.records.some((row) => firstIds.has(row.entityId))).toBe(false);
    expect(second.watermarkSeq).toBeGreaterThanOrEqual(first.watermarkSeq);
  });

  it("opens an authenticated SSE stream with a ready event", async () => {
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/sync/stream?since=999999999`, {
      headers: { Cookie: dana.cookie },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!buffer.includes("event: ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    expect(buffer).toContain("event: ready");
    await reader.cancel().catch(() => undefined);
  });

  it("applies a push once and returns the same result for a replayed operation", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-push-${stamp}`;
    const opId = `op-${stamp}`;
    const body = {
      clientId: "test-desktop",
      operations: [
        {
          opId,
          entityType: "contact",
          entityId: id,
          operation: "upsert",
          payload: contactPayload(id, `push.${stamp}@example.com`),
        },
      ],
    };

    const first = await apiJson<PushResult>(dana, "/api/sync/push", { method: "POST", json: body });
    expect(first.results[0].status).toBe("applied");
    expect(first.results[0].seq).toBeGreaterThan(0);

    const second = await apiJson<PushResult>(dana, "/api/sync/push", { method: "POST", json: body });
    expect(second.results[0]).toEqual(first.results[0]);
    expect(await prismaUnscoped.syncReceipt.count({ where: { workspaceId, clientId: "test-desktop", opId } })).toBe(1);
    expect(await prismaUnscoped.syncChange.count({ where: { workspaceId, entityId: id } })).toBe(1);
  });

  it("keeps a delete tombstone when a stale create is replayed", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-tombstone-${stamp}`;
    const create = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `create-tombstone-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `tombstone.${stamp}@example.com`),
          },
        ],
      },
    });
    expect(create.results[0].status).toBe("applied");

    const deleted = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `delete-tombstone-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "delete",
          },
        ],
      },
    });
    expect(deleted.results[0].status).toBe("applied");

    const stale = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `stale-tombstone-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `tombstone.${stamp}@example.com`),
          },
        ],
      },
    });
    expect(stale.results[0].status).toBe("conflict");
    const row = await prismaUnscoped.contact.findUnique({ where: { id } });
    expect(row?.deletedAt).toBeTruthy();
  });

  it("rejects an update based on a stale version without overwriting the server row", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-conflict-${stamp}`;
    const first = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `create-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `conflict.${stamp}@example.com`),
          },
        ],
      },
    });
    const version = first.results[0].serverVersion!;
    await apiJson(dana, `/api/contacts/${id}`, { method: "PATCH", json: { title: "Server edit" } });

    const second = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `stale-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            baseVersion: version,
            payload: { ...contactPayload(id, `conflict.${stamp}@example.com`), title: "Offline edit" },
          },
        ],
      },
    });
    expect(second.results[0].status).toBe("conflict");
    const row = await prismaUnscoped.contact.findUnique({ where: { id } });
    expect(row?.title).toBe("Server edit");
  });

  it("refuses a delete based on a stale version and accepts the current one", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-delete-conflict-${stamp}`;
    const created = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `delete-create-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `delete.conflict.${stamp}@example.com`),
          },
        ],
      },
    });
    const staleVersion = created.results[0].serverVersion!;
    await apiJson(dana, `/api/contacts/${id}`, { method: "PATCH", json: { title: "Edited in the cloud" } });

    const stale = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `stale-delete-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "delete",
            baseVersion: staleVersion,
          },
        ],
      },
    });
    expect(stale.results[0].status).toBe("conflict");
    expect(stale.results[0].serverRow?.title).toBe("Edited in the cloud");

    const current = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `current-delete-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "delete",
            baseVersion: stale.results[0].serverVersion,
          },
        ],
      },
    });
    expect(current.results[0].status).toBe("applied");
    expect((await prismaUnscoped.contact.findUnique({ where: { id } }))?.deletedAt).toBeTruthy();
  });

  it("classifies a missing related record as a retryable dependency rejection", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-dependency-${stamp}`;
    const body = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `dependency-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: {
              ...contactPayload(id, `dependency.${stamp}@example.com`),
              companyId: `missing-company-${stamp}`,
            },
          },
        ],
      },
    });

    expect(body.results[0].status).toBe("rejected");
    expect(body.results[0].reason).toBe("dependency");
    // Nothing was created, so there is no server row to fall back to.
    expect(body.results[0].serverRow).toBeNull();
    expect(await prismaUnscoped.contact.findUnique({ where: { id } })).toBeNull();
  });

  it("classifies an invalid update as a validation rejection with the server row", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const id = `sync-validation-${stamp}`;
    await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `create-validation-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `validation.${stamp}@example.com`),
          },
        ],
      },
    });

    const body = await apiJson<PushResult>(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `invalid-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: { ...contactPayload(id, `validation.${stamp}@example.com`), lastActivityAt: "not-a-date" },
          },
        ],
      },
    });

    expect(body.results[0].status).toBe("rejected");
    expect(body.results[0].reason).toBe("validation");
    // The existing row lets the desktop discard the local edit and revert.
    expect(body.results[0].serverRow?.email).toBe(`validation.${stamp}@example.com`);
  });

  it("accepts read-only API keys for pull but not push", async () => {
    const created = await apiJson<{ token: string }>(dana, "/api/api-keys", {
      method: "POST",
      json: { name: "Desktop read only", scopes: ["records.read"], expiresInDays: 30 },
    });
    const { url } = await getTestServer();
    const auth = { Authorization: `Bearer ${created.token}` };
    const status = await fetch(`${url}/api/sync/status`, { headers: auth });
    expect(status.status).toBe(200);
    const push = await fetch(`${url}/api/sync/push`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", Origin: ORIGIN, "X-Moonlight-CSRF": "1" },
      body: JSON.stringify({
        clientId: "read-only-desktop",
        operations: [
          {
            opId: `read-only-${Date.now()}`,
            entityType: "contact",
            entityId: `read-only-${Date.now()}`,
            operation: "upsert",
            payload: { firstName: "No", lastName: "Write", email: "no.write@example.com" },
          },
        ],
      }),
    });
    expect(push.status).toBe(403);
  });

  it("does not let a push address a record in another workspace", async () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const otherWorkspace = await prismaUnscoped.workspace.create({
      data: { name: `Other ${stamp}`, slug: `other-${stamp}` },
    });
    const id = `cross-workspace-${stamp}`;
    await prismaUnscoped.contact.create({
      data: {
        id,
        workspaceId: otherWorkspace.id,
        firstName: "Other",
        lastName: "Tenant",
        email: `other.${stamp}@example.com`,
        city: "Elsewhere",
        state: "CA",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: dana.userId,
      },
    });

    const response = await request(dana, "/api/sync/push", {
      method: "POST",
      json: {
        clientId: "test-desktop",
        operations: [
          {
            opId: `cross-${stamp}`,
            entityType: "contact",
            entityId: id,
            operation: "upsert",
            payload: contactPayload(id, `cross.${stamp}@example.com`),
          },
        ],
      },
    });
    const body = (await response.json()) as PushResult;
    expect(response.status).toBe(200);
    expect(body.results[0].status).toBe("conflict");
    const row = await prismaUnscoped.contact.findUnique({ where: { id } });
    expect(row?.workspaceId).toBe(otherWorkspace.id);
  });
});
