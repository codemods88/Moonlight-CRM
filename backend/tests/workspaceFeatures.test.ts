import { describe, expect, it } from "bun:test";
import { apiJson, login, request, type Session } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);

describe("workspace features", () => {
  it("restores soft-deleted records from trash", async () => {
    const admin = await login(DANA);
    const created = await apiJson<{ record: { id: string } }>(admin, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "Trash",
        lastName: `Test${run}`,
        email: `trash.${run}@example.test`,
        city: "Reno",
        ownerId: admin.userId,
      },
    });
    await apiJson(admin, `/api/contacts/${created.record.id}`, { method: "DELETE" });
    const trashed = await apiJson<{ rows: { id: string }[] }>(admin, "/api/trash?objectType=contact");
    expect(trashed.rows.some((row) => row.id === created.record.id)).toBe(true);

    const restored = await apiJson<{ restored: number }>(admin, "/api/trash/restore", {
      method: "POST",
      json: { objectType: "contact", ids: [created.record.id] },
    });
    expect(restored.restored).toBe(1);
    const detail = await apiJson<{ record: { id: string } }>(admin, `/api/contacts/${created.record.id}`);
    expect(detail.record.id).toBe(created.record.id);
  });

  it("stores custom fields, tags and a calculated lead score", async () => {
    const admin = await login(DANA);
    const field = await apiJson<{ field: { id: string; key: string } }>(admin, "/api/custom-fields", {
      method: "POST",
      json: { objectType: "contact", label: `Roof type ${run}`, type: "text" },
    });
    expect(field.field.key).toContain("roof_type");

    const contact = await apiJson<{ record: { id: string } }>(admin, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "Scored",
        lastName: `Lead${run}`,
        email: `scored.${run}@example.test`,
        city: "Boise",
        ownerId: admin.userId,
        lifecycleStage: "Sales qualified lead",
        leadStatus: "Connected",
      },
    });

    const updated = await apiJson<{ meta: { tags: string[]; customFields: Record<string, string> } }>(
      admin,
      `/api/records/contact/${contact.record.id}/meta`,
      {
        method: "PATCH",
        json: { tags: ["priority", "priority", "roof"], customFields: { roof_type: "Tile" } },
      },
    );
    expect(updated.meta.tags).toEqual(["priority", "roof"]);
    expect(updated.meta.customFields.roof_type).toBe("Tile");

    const score = await apiJson<{ leadScore: number }>(admin, `/api/contacts/${contact.record.id}/score`, {
      method: "POST",
      json: {},
    });
    expect(score.leadScore).toBeGreaterThan(0);
    expect(score.leadScore).toBeLessThanOrEqual(100);
  });

  it("records manual email in the outbox and lets an admin update it", async () => {
    const admin: Session = await login(DANA);
    const email = await apiJson<{ email: { id: string; status: string } }>(admin, "/api/outbox", {
      method: "POST",
      json: { toEmail: `outbox.${run}@example.test`, subject: "Hello", body: "Queued, never sent." },
    });
    expect(email.email.status).toBe("queued");

    const sent = await apiJson<{ email: { status: string } }>(admin, `/api/outbox/${email.email.id}`, {
      method: "PATCH",
      json: { status: "sent" },
    });
    expect(sent.email.status).toBe("sent");

    const list = await apiJson<{ emails: { id: string; status: string }[] }>(admin, "/api/outbox");
    expect(list.emails.find((row) => row.id === email.email.id)?.status).toBe("sent");
  });

  it("optionally restricts members to their team's records", async () => {
    const admin = await login(DANA);
    const member = await login("priya.raman@brightwavesolar.example");
    await apiJson(admin, "/api/settings/workspace", { method: "PATCH", json: { teamScoping: true } });
    try {
      const settings = await apiJson<{
        users: { id: string; team: { id: string } | null }[];
      }>(admin, "/api/settings");
      const teamId = settings.users.find((user) => user.id === member.userId)?.team?.id;
      const teamUserIds = new Set(settings.users.filter((user) => user.team?.id === teamId).map((user) => user.id));
      const contacts = await apiJson<{ rows: { id: string; lastName: string; ownerId: string }[]; total: number }>(
        member,
        "/api/contacts?pageSize=1000",
      );
      expect(contacts.total).toBeGreaterThan(0);
      expect(contacts.total).toBeLessThan(400);
      expect(contacts.rows.every((row) => teamUserIds.has(row.ownerId))).toBe(true);
      const all = await apiJson<{ rows: { id: string; ownerId: string }[] }>(admin, "/api/contacts?pageSize=1000");
      const foreign = all.rows.find((row) => !teamUserIds.has(row.ownerId));
      expect(foreign).toBeTruthy();
      if (foreign) {
        const blocked = await request(member, `/api/contacts/${foreign.id}`);
        expect(blocked.status).toBe(404);
      }

      const [companies, deals, tickets, tasks, conversations, outbox, notifications] = await Promise.all([
        apiJson<{ rows: { ownerId: string }[] }>(member, "/api/companies?pageSize=1000"),
        apiJson<{ rows: { ownerId: string }[] }>(member, "/api/deals?pageSize=1000"),
        apiJson<{ rows: { ownerId: string }[] }>(member, "/api/tickets?pageSize=1000"),
        apiJson<{ rows: { assigneeId: string | null }[] }>(member, "/api/tasks?pageSize=1000"),
        apiJson<{ conversations: { assignee: { id: string } | null }[] }>(member, "/api/conversations"),
        apiJson<{ emails: { createdById: string | null }[] }>(member, "/api/outbox"),
        apiJson<{ notifications: { userId: string }[] }>(member, "/api/notifications"),
      ]);
      expect(companies.rows.every((row) => teamUserIds.has(row.ownerId))).toBe(true);
      expect(deals.rows.every((row) => teamUserIds.has(row.ownerId))).toBe(true);
      expect(tickets.rows.every((row) => teamUserIds.has(row.ownerId))).toBe(true);
      expect(tasks.rows.every((row) => Boolean(row.assigneeId) && teamUserIds.has(row.assigneeId!))).toBe(true);
      expect(
        conversations.conversations.every((row) => Boolean(row.assignee) && teamUserIds.has(row.assignee!.id)),
      ).toBe(true);
      expect(outbox.emails.every((row) => Boolean(row.createdById) && teamUserIds.has(row.createdById!))).toBe(true);
      expect(notifications.notifications.every((row) => row.userId === member.userId)).toBe(true);

      const visibleContactIds = new Set(contacts.rows.map((row) => row.id));
      const search = await apiJson<{ contacts: { id: string }[] }>(
        member,
        `/api/search?q=${encodeURIComponent(contacts.rows[0]?.lastName ?? "a")}`,
      );
      expect(search.contacts.every((row) => visibleContactIds.has(row.id))).toBe(true);
    } finally {
      await apiJson(admin, "/api/settings/workspace", { method: "PATCH", json: { teamScoping: false } });
    }
  });

  it("serves security headers and rejects a foreign mutation origin", async () => {
    const admin = await login(DANA);
    const health = await request(null, "/api/health");
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("x-frame-options")).toBe("DENY");

    const { url } = await import("./helpers").then((helpers) => helpers.getTestServer());
    const response = await fetch(`${url}/api/contacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", Cookie: admin.cookie },
      body: JSON.stringify({ firstName: "Bad", lastName: "Origin" }),
    });
    expect(response.status).toBe(403);
  });
});
