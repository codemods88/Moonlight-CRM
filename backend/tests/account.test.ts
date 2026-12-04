import { afterAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, request } from "./helpers";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const created: string[] = [];
const run = Date.now().toString(36);

async function signup(label: string, password = "demo-pass-123") {
  const email = `qa.${label}.${run}@brightwavesolar.example`.toLowerCase();
  const response = await request(null, "/api/auth/sign-up/email", {
    method: "POST",
    json: { name: `QA ${label}`, email, password },
  });
  if (!response.ok) throw new Error(`Signup failed: ${response.status} ${await response.text()}`);
  const cookie = response.headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");
  const me = (await (await fetch(`${(await getTestServer()).url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string };
  };
  created.push(email);
  return { email, password, cookie, id: me.user.id };
}

async function cleanup() {
  const { prisma } = await import("../src/lib/prisma");
  for (const email of created) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) continue;
    await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: user.id }, { actorId: user.id }] } });
    await prisma.notification.deleteMany({ where: { userId: user.id } });
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await prisma.account.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } }).catch(() => undefined);
  }
}

afterAll(cleanup);

describe("account security", () => {
  it("blocks sign-in for suspended accounts", async () => {
    await getTestServer();
    const member = await signup("suspended");
    const { prisma } = await import("../src/lib/prisma");
    await prisma.user.update({ where: { id: member.id }, data: { disabledAt: new Date() } });

    const response = await request(null, "/api/auth/sign-in/email", {
      method: "POST",
      json: { email: member.email, password: member.password },
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("suspended");
  });

  it("lets an admin issue a working password reset link", async () => {
    await getTestServer();
    const member = await signup("reset");
    const admin = await login(DEMO_EMAIL);

    const link = await apiJson<{ token: string; url: string; email: string }>(
      admin,
      `/api/account/reset-link/${member.id}`,
      { method: "POST", json: {} },
    );
    expect(link.email).toBe(member.email);
    expect(link.url).toContain("/reset-password?token=");
    expect(link.token.length).toBeGreaterThan(10);

    const reset = await request(null, "/api/auth/reset-password", {
      method: "POST",
      json: { newPassword: "brand-new-pass-123", token: link.token },
    });
    expect(reset.status).toBe(200);

    const oldLogin = await request(null, "/api/auth/sign-in/email", {
      method: "POST",
      json: { email: member.email, password: member.password },
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(null, "/api/auth/sign-in/email", {
      method: "POST",
      json: { email: member.email, password: "brand-new-pass-123" },
    });
    expect(newLogin.status).toBe(200);

    const { prisma } = await import("../src/lib/prisma");
    const audit = await prisma.auditLog.findFirst({
      where: { action: "auth.password_reset_requested", entityId: member.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.metadata).toContain(link.token);
  });

  it("changes a password and revokes the other session", async () => {
    await getTestServer();
    const member = await signup("changepw");
    const second = await login(member.email, member.password);

    const changed = await request(
      { cookie: member.cookie, userId: member.id, role: "member", name: "QA" },
      "/api/auth/change-password",
      {
        method: "POST",
        json: { currentPassword: member.password, newPassword: "another-pass-123", revokeOtherSessions: true },
      },
    );
    expect(changed.status).toBe(200);
    const rotated = changed.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    expect(rotated.length).toBeGreaterThan(0);

    const meWithSecond = await request(second, "/api/me");
    expect(meWithSecond.status).toBe(401);
    const meWithFirst = await request({ cookie: rotated, userId: member.id, role: "member", name: "QA" }, "/api/me");
    expect(meWithFirst.status).toBe(200);
  });

  it("deletes a member's own account after confirmation", async () => {
    await getTestServer();
    const member = await signup("delete");
    const session = { cookie: member.cookie, userId: member.id, role: "member", name: "QA" };

    const refused = await request(session, "/api/account", {
      method: "DELETE",
      json: { confirmEmail: "wrong@brightwavesolar.example" },
    });
    expect(refused.status).toBe(400);

    const deleted = await request(session, "/api/account", {
      method: "DELETE",
      json: { confirmEmail: member.email },
    });
    expect(deleted.status).toBe(200);

    const me = await request(session, "/api/me");
    expect(me.status).toBe(401);
    created.splice(created.indexOf(member.email), 1);
  });

  it("records successful and failed sign-in attempts", async () => {
    await getTestServer();
    const since = new Date(Date.now() - 1000);
    const admin = await login(DEMO_EMAIL);
    const failed = await request(null, "/api/auth/sign-in/email", {
      method: "POST",
      json: { email: "nobody@brightwavesolar.example", password: "wrong-password" },
    });
    expect(failed.status).toBe(401);

    const { prisma } = await import("../src/lib/prisma");
    const signedIn = await prisma.auditLog.findFirst({
      where: { action: "auth.signed_in", actorId: admin.userId, createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
    });
    const signInFailed = await prisma.auditLog.findFirst({
      where: { action: "auth.sign_in_failed", createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
    });
    expect(signedIn?.metadata).toContain("email");
    expect(signInFailed?.metadata).toContain("nobody@brightwavesolar.example");
    expect(signInFailed?.metadata).not.toContain("wrong-password");
  });

  it("has explicit rate limiting enabled", async () => {
    const { auth } = await import("../src/lib/auth");
    const options = (auth as unknown as { options?: { rateLimit?: { enabled?: boolean } } }).options;
    expect(options?.rateLimit?.enabled).toBe(true);
  });
});
