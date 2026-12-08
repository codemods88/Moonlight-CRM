import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";
const unique = Date.now().toString(36);
const memberEmail = `settings.qa.${unique}@brightwavesolar.example`;
const memberPassword = "demo-pass-123";

let dana: Session;
let member: Session;
let contactId = "";

async function signup(name: string, email: string, password: string) {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password }),
  });
  expect(response.status).toBe(200);
  await markEmailVerified(email);
  return login(email, password);
}


beforeAll(async () => {
  dana = await login(DANA);
  const created = await apiJson<{ invite: { token: string } }>(dana, "/api/workspaces/invites", {
    method: "POST",
    json: { email: memberEmail, role: "member" },
  });
  member = await signup("Settings QA", memberEmail, memberPassword);
  await apiJson(member, "/api/workspaces/accept", { method: "POST", json: { token: created.invite.token } });
});

afterAll(async () => {
  if (contactId) await request(dana, `/api/contacts/${contactId}`, { method: "DELETE" }).catch(() => undefined);
  await request(dana, `/api/settings/users/${member.userId}`, { method: "DELETE" }).catch(() => undefined);
});

describe("settings administration", () => {
  it("keeps audit entries out of the member settings payload and API", async () => {
    const payload = await apiJson<{ auditLogs?: unknown[]; canManage?: boolean }>(member, "/api/settings");
    expect(payload.auditLogs).toBeUndefined();
    expect(payload.canManage).toBe(false);

    const audit = await request(member, "/api/settings/audit");
    expect(audit.status).toBe(403);
    const exported = await request(member, "/api/settings/audit/export");
    expect(exported.status).toBe(403);
  });

  it("limits the member settings payload to directory and workspace data", async () => {
    type SettingsPayload = {
      users: Record<string, unknown>[];
      teams: unknown[];
      workspace: Record<string, unknown> | null;
      permissionCatalog?: unknown;
      canManage?: boolean;
    };

    const payload = await apiJson<SettingsPayload>(member, "/api/settings");
    expect(payload.canManage).toBe(false);
    expect(payload.permissionCatalog).toBeUndefined();
    expect(Array.isArray(payload.teams)).toBe(true);
    expect(payload.workspace).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      slug: expect.any(String),
    });

    const row = payload.users.find((user) => user.id === member.userId);
    expect(row).toBeDefined();
    expect(Object.keys(row!).sort()).toEqual(
      ["email", "id", "image", "jobTitle", "name", "role", "team"].sort(),
    );
    expect(row).toMatchObject({ email: memberEmail, role: "member" });
    expect(
      payload.users.every(
        (user) =>
          !("permissions" in user) &&
          !("effectivePermissions" in user) &&
          !("dataScope" in user),
      ),
    ).toBe(true);

    const adminPayload = await apiJson<SettingsPayload & { permissionCatalog?: unknown[] }>(dana, "/api/settings");
    const managed = adminPayload.users.find((user) => user.id === member.userId);
    expect(managed).toHaveProperty("permissions");
    expect(managed).toHaveProperty("effectivePermissions");
    expect(managed).toHaveProperty("dataScope");
    expect(managed).toHaveProperty("lastActiveAt");
    expect(managed).toHaveProperty("disabledAt");
    expect(managed).toHaveProperty("twoFactorEnabled");
    expect(adminPayload.permissionCatalog?.length).toBeGreaterThan(0);
  });

  it("filters and paginates the audit log for admins", async () => {
    const filtered = await apiJson<{
      rows: { action: string; summary: string; actor: { name: string } | null; metadata: Record<string, unknown> | null }[];
      total: number;
      page: number;
      pageSize: number;
    }>(dana, `/api/settings/audit?q=${encodeURIComponent(memberEmail)}&action=workspace.joined&pageSize=25`);
    expect(filtered.pageSize).toBe(25);
    expect(filtered.total).toBeGreaterThan(0);
    const signup = filtered.rows.find((row) => row.action === "workspace.joined" && row.summary.includes(memberEmail));
    expect(signup).toBeTruthy();
    expect(signup?.actor?.name).toBe("Settings QA");

    const paged = await apiJson<{ rows: unknown[]; page: number }>(dana, "/api/settings/audit?page=2&pageSize=25");
    expect(paged.page).toBe(2);
    expect(paged.rows.length).toBeLessThanOrEqual(25);

    const exported = await request(dana, `/api/settings/audit/export?action=workspace.joined`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    const csv = await exported.text();
    expect(csv).toContain("Created at,Action,Actor");
    expect(csv).toContain("workspace.joined");
  });

  it("exports the user directory for access review and refuses members", async () => {
    const exported = await request(dana, "/api/settings/users/export");
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toContain("text/csv");
    const csv = await exported.text();
    expect(csv.split("\n")[0]).toContain("Name,Email,Role,Status,Team");
    expect(csv).toContain(memberEmail);

    const denied = await request(member, "/api/settings/users/export");
    expect(denied.status).toBe(403);
  });

  it("records before/after metadata on access changes", async () => {
    await apiJson(dana, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { jobTitle: "QA engineer" },
    });
    const audit = await apiJson<{
      rows: { action: string; metadata: { before?: { jobTitle: string | null }; after?: { jobTitle: string | null } } | null }[];
    }>(dana, `/api/settings/audit?action=user.updated&pageSize=25`);
    const entry = audit.rows.find((row) => row.metadata?.after?.jobTitle === "QA engineer");
    expect(entry).toBeTruthy();
    expect(entry?.metadata?.before?.jobTitle).not.toBe("QA engineer");
  });

  it("creates a team and assigns a member to it", async () => {
    const created = await apiJson<{ team: { id: string; name: string } }>(dana, "/api/settings/teams", {
      method: "POST",
      json: { name: `QA Team ${unique}`, description: "Settings verification" },
    });
    expect(created.team.name).toBe(`QA Team ${unique}`);

    await apiJson(dana, `/api/settings/users/${member.userId}`, {
      method: "PATCH",
      json: { teamId: created.team.id },
    });
    const settings = await apiJson<{ teams: { id: string }[]; users: { id: string; team: { name: string } | null }[] }>(
      dana,
      "/api/settings",
    );
    expect(settings.teams.some((team) => team.id === created.team.id)).toBe(true);
    expect(settings.users.find((user) => user.id === member.userId)?.team?.name).toBe(`QA Team ${unique}`);

    const duplicate = await request(dana, "/api/settings/teams", {
      method: "POST",
      json: { name: `QA Team ${unique}` },
    });
    expect(duplicate.status).toBe(400);
  });

  it("suspends a member, revokes their cookie and prevents a usable session", async () => {
    const suspended = await apiJson<{ user: { disabledAt: string | null } }>(
      dana,
      `/api/settings/users/${member.userId}`,
      { method: "PATCH", json: { disabled: true } },
    );
    expect(suspended.user.disabledAt).toBeTruthy();

    const me = await request(member, "/api/me");
    expect(me.status).toBe(401);

    const { url } = await getTestServer();
    const signIn = await fetch(`${url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email: memberEmail, password: memberPassword }),
    });
    if (signIn.ok) {
      const cookie = signIn.headers
        .getSetCookie()
        .map((item) => item.split(";")[0])
        .join("; ");
      const blocked = await fetch(`${url}/api/me`, { headers: { Cookie: cookie } });
      expect(blocked.status).toBe(401);
    }
  });

  it("deletes a member after transferring their records and protects the last super admin", async () => {
    const created = await apiJson<{ record: { id: string } }>(dana, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "Owned",
        lastName: `ByMember${unique}`,
        email: `owned.${unique}@inbox.example`,
        city: "Sacramento",
        ownerId: member.userId,
      },
    });
    contactId = created.record.id;

    await apiJson(dana, `/api/settings/users/${member.userId}/sign-out`, { method: "POST", json: {} });

    const deleted = await apiJson<{ transferred: Record<string, number> }>(dana, `/api/settings/users/${member.userId}`, {
      method: "DELETE",
    });
    expect(deleted.transferred.contacts).toBeGreaterThan(0);

    const contact = await apiJson<{ record: { ownerId: string } }>(dana, `/api/contacts/${contactId}`);
    expect(contact.record.ownerId).toBe(dana.userId);
    await apiJson(dana, `/api/contacts/${contactId}`, { method: "DELETE" });
    contactId = "";

    const self = await request(dana, `/api/settings/users/${dana.userId}`, { method: "DELETE" });
    expect(self.status).toBe(400);
    const demote = await request(dana, `/api/settings/users/${dana.userId}`, {
      method: "PATCH",
      json: { role: "admin" },
    });
    expect(demote.status).toBe(400);
  });
});
