import { afterAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, markEmailVerified, request } from "./helpers";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const ADMIN_EMAIL = "marcus.oyelaran@brightwavesolar.example";
const created: string[] = [];
const run = Date.now().toString(36);

async function signup(label: string, password = "demo-pass-123", joinWorkspace = false) {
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
  const result = { email, password, cookie, id: me.user.id };
  if (joinWorkspace) {
    await markEmailVerified(email);
    const admin = await login(DEMO_EMAIL);
    const invite = await apiJson<{ invite: { token: string } }>(admin, "/api/workspaces/invites", {
      method: "POST",
      json: { email, role: "member" },
    });
    const joined = await fetch(`${(await getTestServer()).url}/api/workspaces/accept`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: cookie,
        "X-Moonlight-CSRF": "1",
      },
      body: JSON.stringify({ token: invite.invite.token }),
    });
    if (!joined.ok) throw new Error(`Join failed: ${joined.status} ${await joined.text()}`);
  }
  return result;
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
  it("rejects signup passwords shorter than 12 characters", async () => {
    await getTestServer();
    const response = await request(null, "/api/auth/sign-up/email", {
      method: "POST",
      json: {
        name: "Short Password",
        email: `qa.short.${run}@brightwavesolar.example`,
        password: "short-pass1",
      },
    });
    expect(response.status).toBe(400);
  });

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

  it("keeps Better Auth's unauthenticated reset endpoints closed", async () => {
    await getTestServer();
    const requestReset = await request(null, "/api/auth/request-password-reset", {
      method: "POST",
      json: { email: DEMO_EMAIL },
    });
    expect(requestReset.status).toBe(404);
    const reset = await request(null, "/api/auth/reset-password", {
      method: "POST",
      json: { newPassword: "not-used-password-123", token: "not-a-real-token" },
    });
    expect(reset.status).toBe(404);
  });

  it("lets an admin issue a working password reset link", async () => {
    await getTestServer();
    const member = await signup("reset", "demo-pass-123", true);
    const admin = await login(DEMO_EMAIL);

    const link = await apiJson<{ token: string; url: string; email: string }>(
      admin,
      `/api/account/reset-link/${member.id}`,
      { method: "POST", json: {} },
    );
    expect(link.email).toBe(member.email);
    expect(link.url).toContain("/reset-password?token=");
    expect(link.token.length).toBeGreaterThan(10);

    const { prismaUnscoped } = await import("../src/lib/prisma");
    const stored = await prismaUnscoped.passwordResetLink.findUnique({ where: { userId: member.id } });
    expect(stored).not.toBeNull();
    expect(stored?.ciphertext.startsWith("v1.")).toBe(true);
    expect(stored?.ciphertext).not.toContain(link.token);
    expect(
      await prismaUnscoped.verification.count({
        where: { value: member.id, identifier: { startsWith: "reset-password:" } },
      }),
    ).toBe(0);

    const replacement = await apiJson<{ token: string; url: string }>(
      admin,
      `/api/account/reset-link/${member.id}`,
      { method: "POST", json: {} },
    );
    expect(replacement.token).not.toBe(link.token);
    const replaced = await prismaUnscoped.passwordResetLink.findUnique({ where: { userId: member.id } });
    expect(replaced?.ciphertext).not.toBe(stored?.ciphertext);
    expect(replaced?.ciphertext).not.toContain(replacement.token);

    const stale = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { newPassword: "stale-token-pass-123", token: link.token },
    });
    expect(stale.status).not.toBe(200);

    const short = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { newPassword: "too-short", token: replacement.token },
    });
    expect(short.status).toBe(400);

    const reset = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { newPassword: "brand-new-pass-123", token: replacement.token },
    });
    expect(reset.status).toBe(200);
    expect(await prismaUnscoped.passwordResetLink.findUnique({ where: { userId: member.id } })).toBeNull();
    const replay = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { newPassword: "replay-password-123", token: replacement.token },
    });
    expect(replay.status).toBe(400);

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
    expect(audit?.metadata ?? "").not.toContain(link.token);
    expect(audit?.metadata ?? "").not.toContain(replacement.token);
    expect(audit?.metadata ?? "").not.toContain("reset-password?token");
  });

  it("does not let an admin issue a reset link for a Super Admin", async () => {
    await getTestServer();
    const admin = await login(ADMIN_EMAIL);
    const dana = await login(DEMO_EMAIL);
    const response = await request(admin, `/api/account/reset-link/${dana.userId}`, {
      method: "POST",
      json: {},
    });
    expect(response.status).toBe(403);

    const allowed = await apiJson<{ token: string; url: string }>(dana, `/api/account/reset-link/${admin.userId}`, {
      method: "POST",
      json: {},
    });
    expect(allowed.url).toContain("/reset-password?token=");
    expect(allowed.token.length).toBeGreaterThan(10);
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
