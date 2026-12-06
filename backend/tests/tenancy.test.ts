import { afterAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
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
  const session = { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
  // Shared-inbox routing, sequences and quarantine are Growth features.
  await apiJson(session, "/api/settings/plan", { method: "PUT", json: { planId: "growth" } });
  return session;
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

    const foreignTaskContact = await request(a, "/api/tasks", {
      method: "POST",
      json: {
        title: `Cross-tenant task contact ${run}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        assigneeId: a.userId,
        contactId: created.record.id,
      },
    });
    expect(foreignTaskContact.status).toBe(400);

    const ownTask = await apiJson<{ record: { id: string } }>(a, "/api/tasks", {
      method: "POST",
      json: {
        title: `Own task ${run}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        assigneeId: a.userId,
      },
    });
    const foreignTaskUpdate = await request(a, `/api/tasks/${ownTask.record.id}`, {
      method: "PATCH",
      json: { contactId: created.record.id },
    });
    expect(foreignTaskUpdate.status).toBe(400);

    const sequence = await apiJson<{ sequence: { id: string } }>(a, "/api/sequences", {
      method: "POST",
      json: { name: `Cross-tenant sequence ${run}` },
    });
    const foreignEnrollment = await request(a, `/api/sequences/${sequence.sequence.id}/enroll`, {
      method: "POST",
      json: { contactIds: [created.record.id] },
    });
    expect(foreignEnrollment.status).toBe(400);

    const bUser = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: b.userId } });
    const suppression = await prismaUnscoped.emailSuppression.create({
      data: {
        workspaceId: bUser.workspaceId!,
        email: `suppressed.${run}@example.test`,
        reason: "manual",
      },
    });
    const suppressions = await apiJson<{ suppressions: { id: string; email: string }[] }>(
      a,
      "/api/mailboxes/suppressions",
    );
    expect(suppressions.suppressions.some((row) => row.id === suppression.id)).toBe(false);
    expect((await request(a, `/api/mailboxes/suppressions/${suppression.id}`, { method: "DELETE" })).status).toBe(
      404,
    );

    const attachment = await prismaUnscoped.emailOutboxAttachment.create({
      data: {
        workspaceId: bUser.workspaceId!,
        filename: `foreign-${run}.txt`,
        contentType: "text/plain",
        size: 3,
        content: Buffer.from("nope"),
        scanStatus: "quarantined",
        scanDetail: "test",
      },
    });
    const foreignAttachments = await apiJson<{ attachments: { id: string }[] }>(
      a,
      "/api/attachment-quarantine",
    );
    expect(foreignAttachments.attachments.some((row) => row.id === attachment.id)).toBe(false);
    expect(
      (await request(a, `/api/attachment-quarantine/outbox/${attachment.id}/reject`, { method: "POST", json: {} }))
        .status,
    ).toBe(404);

    const company = await apiJson<{ record: { id: string } }>(b, "/api/companies", {
      method: "POST",
      json: { name: `Isolated Company ${run}` },
    });
    const foreignTaskCompany = await request(a, "/api/tasks", {
      method: "POST",
      json: {
        title: `Cross-tenant task company ${run}`,
        dueDate: new Date(Date.now() + 86400000).toISOString(),
        assigneeId: a.userId,
        companyId: company.record.id,
      },
    });
    expect(foreignTaskCompany.status).toBe(400);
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

    const [aSummary, bSummary] = await Promise.all([
      apiJson<{ counts: { all: number }; total: number; rows: { id: string }[] }>(
        a,
        "/api/tickets/summary?include=rows&page=1&pageSize=25",
      ),
      apiJson<{ counts: { all: number }; total: number; rows: { id: string }[] }>(
        b,
        "/api/tickets/summary?include=rows&page=1&pageSize=25",
      ),
    ]);
    expect(aSummary.counts.all).toBe(0);
    expect(aSummary.total).toBe(0);
    expect(aSummary.rows).toEqual([]);
    expect(bSummary.counts.all).toBe(1);
    expect(bSummary.total).toBe(1);
    expect(bSummary.rows.map((row) => row.id)).toEqual([ticket.record.id]);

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
