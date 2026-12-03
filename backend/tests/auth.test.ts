import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, ORIGIN, request } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";
const PRIYA = "priya.raman@brightwavesolar.example";

afterAll(async () => {
  await getTestServer();
});

describe("authentication", () => {
  it("signs Dana in with email and password and returns her super admin profile", async () => {
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email: DANA, password: "hubspot-demo" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    const session = await login(DANA);
    expect(session.role).toBe("super_admin");
    const me = await request(session, "/api/me");
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: { email: string; role: string; team: unknown } };
    expect(body.user.email).toBe(DANA);
    expect(body.user.role).toBe("super_admin");
    expect(body.user.team).toBeTruthy();
  });

  it("rejects a wrong password and an unknown email", async () => {
    const { url } = await getTestServer();
    for (const credentials of [
      { email: DANA, password: "not-the-password" },
      { email: "nobody@brightwavesolar.example", password: "hubspot-demo" },
    ]) {
      const response = await fetch(`${url}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify(credentials),
      });
      expect(response.status).toBe(401);
    }
  });

  it("rejects sign-in attempts from an untrusted origin", async () => {
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ email: DANA, password: "hubspot-demo" }),
    });
    expect(response.status).toBe(403);
  });

  it("returns 401 for protected endpoints without a session", async () => {
    for (const path of ["/api/me", "/api/contacts", "/api/deals", "/api/tickets", "/api/tasks", "/api/reports", "/api/settings"]) {
      const response = await request(null, path);
      expect(response.status).toBe(401);
    }
  });

  it("invalidates the session on sign-out", async () => {
    const session = await login(DANA);
    const signOut = await request(session, "/api/auth/sign-out", { method: "POST", json: {} });
    expect(signOut.status).toBe(200);
    const me = await request(session, "/api/me");
    expect(me.status).toBe(401);
  });

  it("never stores IP addresses or user agents on sessions", async () => {
    await login(DANA);
    const { dbPath } = await getTestServer();
    const db = new Database(dbPath, { readonly: true });
    const rows = db.query("SELECT ipAddress, userAgent FROM Session").all() as { ipAddress: string | null; userAgent: string | null }[];
    db.close();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.ipAddress === null && row.userAgent === null)).toBe(true);
  });

  it("blocks non-admin users from admin-only settings mutations", async () => {
    const admin = await login(DANA);
    const member = await login(PRIYA);
    expect(member.role).toBe("member");

    const roleChange = await request(member, `/api/settings/users/${admin.userId}`, {
      method: "PATCH",
      json: { role: "super_admin" },
    });
    expect(roleChange.status).toBe(403);

    const reset = await request(member, "/api/settings/reset-demo", { method: "POST", json: {} });
    expect(reset.status).toBe(403);

    const pipeline = await request(member, "/api/settings/pipelines/seed_pipeline_sales", {
      method: "PATCH",
      json: { stages: [] },
    });
    expect(pipeline.status).toBe(403);
  });


  it("creates public signups with the member role and signs them in", async () => {
    const { url } = await getTestServer();
    const email = "signup.member@brightwavesolar.example";
    const response = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name: "Rae Alvarez", email, password: "demo-pass-123", role: "super_admin" }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    expect(cookie.length).toBeGreaterThan(0);

    const me = await fetch(`${url}/api/me`, { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: { id: string; email: string; name: string; role: string } };
    expect(body.user.email).toBe(email);
    expect(body.user.name).toBe("Rae Alvarez");
    expect(body.user.role).toBe("member");

    const admin = await login(DANA);
    const settings = await apiJson<{
      auditLogs: { action: string; summary: string; entityId: string | null; actor: { name: string } | null }[];
    }>(admin, "/api/settings");
    const signupLog = settings.auditLogs.find(
      (entry) => entry.action === "user.signup" && entry.entityId === body.user.id,
    );
    expect(signupLog).toBeTruthy();
    expect(signupLog?.summary).toContain(email);
    expect(signupLog?.summary).toContain("Rae Alvarez");
    expect(signupLog?.actor?.name).toBe("Rae Alvarez");

    const reset = await fetch(`${url}/api/settings/reset-demo`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(reset.status).toBe(403);
  });

  it("rejects a duplicate email on signup", async () => {
    const { url } = await getTestServer();
    const email = "signup.duplicate@brightwavesolar.example";
    const payload = JSON.stringify({ name: "Duplicate Tester", email, password: "demo-pass-123" });
    const first = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: payload,
    });
    expect(first.status).toBe(200);
    const second = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: payload,
    });
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(second.status).toBeLessThan(500);
  });

  it("allows authenticated members to read CRM records", async () => {
    const member = await login(PRIYA);
    const contacts = await request(member, "/api/contacts?page=1&pageSize=25");
    expect(contacts.status).toBe(200);
    const body = (await contacts.json()) as { rows: unknown[]; total: number };
    expect(body.rows.length).toBe(25);
    expect(body.total).toBe(400);
  });
});
