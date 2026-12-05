import { afterAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const run = Date.now().toString(36);
const ownerA = `tenant.a.${run}@example.test`;
const ownerB = `tenant.b.${run}@example.test`;

async function signupWorkspace(name: string, email: string, workspace: string): Promise<Session> {
  const { url } = await getTestServer();
  const signup = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password: "tenant-pass-123" }),
  });
  expect(signup.status).toBe(200);
  const cookie = signup.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  await markEmailVerified(email);
  const created = await fetch(`${url}/api/workspaces`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      Cookie: cookie,
      "X-Moonlight-CSRF": "1",
    },
    body: JSON.stringify({ name: workspace }),
  });
  expect(created.status).toBe(201);
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

afterAll(async () => {
  const admin = await login("dana.whitfield@brightwavesolar.example");
  for (const email of [ownerA, ownerB]) {
    const found = await apiJson<{ users: { id: string; email: string }[] }>(admin, "/api/settings");
    const user = found.users.find((row) => row.email === email);
    if (user) await request(admin, `/api/settings/users/${user.id}`, { method: "DELETE" }).catch(() => undefined);
  }
});

describe("workspace isolation", () => {
  it("keeps records, searches and direct lookups inside the owning workspace", async () => {
    const a = await signupWorkspace("Tenant A", ownerA, `Tenant A ${run}`);
    const b = await signupWorkspace("Tenant B", ownerB, `Tenant B ${run}`);

    const created = await apiJson<{ record: { id: string; firstName: string } }>(b, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "Isolated",
        lastName: `Record${run}`,
        email: `isolated.${run}@example.test`,
        city: "Austin",
        ownerId: b.userId,
      },
    });

    const hidden = await request(a, `/api/contacts/${created.record.id}`);
    expect(hidden.status).toBe(404);

    const own = await apiJson<{ record: { id: string } }>(b, `/api/contacts/${created.record.id}`);
    expect(own.record.id).toBe(created.record.id);

    const aList = await apiJson<{ rows: { id: string }[]; total: number }>(a, "/api/contacts?pageSize=1000");
    expect(aList.rows.some((row) => row.id === created.record.id)).toBe(false);
    expect(aList.total).toBe(0);

    const search = await apiJson<{ contacts: { id: string }[] }>(a, `/api/search?q=Isolated`);
    expect(search.contacts.some((row) => row.id === created.record.id)).toBe(false);

    const deleteAttempt = await request(a, `/api/contacts/${created.record.id}`, { method: "DELETE" });
    expect(deleteAttempt.status).toBe(404);

    const foreignReset = await request(a, `/api/account/reset-link/${b.userId}`, {
      method: "POST",
      json: {},
    });
    expect(foreignReset.status).toBe(404);

    const foreignAssignee = await request(b, "/api/tasks", {
      method: "POST",
      json: {
        title: `Cross-tenant assignee ${run}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        assigneeId: a.userId,
      },
    });
    expect(foreignAssignee.status).toBe(400);

    const company = await apiJson<{ record: { id: string } }>(b, "/api/companies", {
      method: "POST",
      json: { name: `Isolated Company ${run}` },
    });
    expect((await request(a, `/api/companies/${company.record.id}`)).status).toBe(404);
    expect(
      (
        await request(a, `/api/companies/${company.record.id}`, {
          method: "PATCH",
          json: { name: "Hijacked" },
        })
      ).status,
    ).toBe(404);
    expect((await request(a, `/api/companies/${company.record.id}`, { method: "DELETE" })).status).toBe(404);

    const task = await apiJson<{ record: { id: string } }>(b, "/api/tasks", {
      method: "POST",
      json: {
        title: `Isolated Task ${run}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        assigneeId: b.userId,
      },
    });
    expect((await request(a, `/api/tasks/${task.record.id}`)).status).toBe(404);
    expect(
      (await request(a, `/api/tasks/${task.record.id}/complete`, { method: "PATCH", json: {} })).status,
    ).toBe(404);
    expect((await request(a, `/api/tasks/${task.record.id}`, { method: "DELETE" })).status).toBe(404);

    const ticket = await apiJson<{ record: { id: string } }>(b, "/api/tickets", {
      method: "POST",
      json: { name: `Isolated Ticket ${run}`, primaryContactId: created.record.id },
    });
    expect((await request(a, `/api/tickets/${ticket.record.id}`)).status).toBe(404);
    expect((await request(a, `/api/tickets/${ticket.record.id}`, { method: "DELETE" })).status).toBe(404);

    const view = await apiJson<{ view: { id: string } }>(b, "/api/saved-views", {
      method: "POST",
      json: { objectType: "contact", name: `Isolated View ${run}`, filters: [] },
    });
    expect(
      (
        await request(a, `/api/saved-views/${view.view.id}`, {
          method: "PATCH",
          json: { name: "Hijacked" },
        })
      ).status,
    ).toBe(404);
    expect((await request(a, `/api/saved-views/${view.view.id}`, { method: "DELETE" })).status).toBe(404);

    const field = await apiJson<{ field: { id: string } }>(b, "/api/custom-fields", {
      method: "POST",
      json: { objectType: "contact", label: `Isolated Field ${run}`, type: "text" },
    });
    expect(
      (
        await request(a, `/api/custom-fields/${field.field.id}`, {
          method: "PATCH",
          json: { label: "Hijacked" },
        })
      ).status,
    ).toBe(404);
    expect((await request(a, `/api/custom-fields/${field.field.id}`, { method: "DELETE" })).status).toBe(404);

    const aSettings = await apiJson<{ users: { id: string }[] }>(a, "/api/settings");
    expect(aSettings.users.some((row) => row.id === b.userId)).toBe(false);
    expect(
      (
        await request(a, `/api/settings/users/${b.userId}`, {
          method: "PATCH",
          json: { role: "admin" },
        })
      ).status,
    ).toBe(404);
  });
});
