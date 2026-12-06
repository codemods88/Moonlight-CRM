import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { prismaUnscoped } from "../src/lib/prisma";
import { enableMfa, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

const root = resolve(import.meta.dir, "..", "..");
const TOKEN = "first-admin-recovery-token-for-tests-2026";
const OWNER = `recovery.${Date.now().toString(36)}@example.test`;
const PASSWORD = "first-admin-recovery-pass-123";
const NEW_PASSWORD = "first-admin-rotated-pass-456";

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  process.env.SETUP_TOKEN = TOKEN;
  process.env.BOOTSTRAP_ADMIN_EMAIL = OWNER;
  await getTestServer({ seed: false });
});

afterAll(() => {
  delete process.env.SETUP_TOKEN;
  delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
});

async function signup(name: string, email: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

async function runRecoveryRaw(): Promise<{ code: number; stdout: string; stderr: string; url: string | null }> {
  const proc = Bun.spawn({
    cmd: [process.execPath, "scripts/bootstrap-admin.ts", "recover", "--email", OWNER, "--origin", ORIGIN],
    cwd: root,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr, url: stdout.match(/https?:\/\/\S+/)?.[0] ?? null };
}

async function runRecovery(): Promise<{ code: number; stdout: string; stderr: string; url: string }> {
  const result = await runRecoveryRaw();
  if (!result.url) throw new Error(`Recovery did not print a reset URL:\n${result.stdout}\n${result.stderr}`);
  return { ...result, url: result.url };
}

let owner: Session;
let workspaceId: string;

describe("first Super Admin recovery", () => {
  beforeAll(async () => {
    owner = await signup("Recovery Owner", OWNER);
    const created = await request(owner, "/api/workspaces", {
      method: "POST",
      json: { name: "Recovery Workspace", setupToken: TOKEN },
    });
    expect(created.status).toBe(201);
    workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    await enableMfa(owner, PASSWORD);
    const me = await request(owner, "/api/me");
    expect(me.status).toBe(200);
  });

  it("rotates an expiring reset credential, clears MFA and completes the bootstrap again", async () => {
    const first = await runRecovery();
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("recovery issued");
    expect(first.stdout).toContain("MFA was reset");

    const afterFirst = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: owner.userId },
      select: {
        bootstrapSetupRequired: true,
        bootstrapSetupCompletedAt: true,
        twoFactorEnabled: true,
        disabledAt: true,
      },
    });
    expect(afterFirst.bootstrapSetupRequired).toBe(true);
    expect(afterFirst.bootstrapSetupCompletedAt).toBeNull();
    expect(afterFirst.twoFactorEnabled).toBe(false);
    expect(afterFirst.disabledAt).toBeNull();
    expect(await prismaUnscoped.twoFactor.findUnique({ where: { userId: owner.userId } })).toBeNull();
    expect(await prismaUnscoped.session.count({ where: { userId: owner.userId } })).toBe(0);
    expect(await prismaUnscoped.passwordResetLink.count({ where: { userId: owner.userId } })).toBe(1);

    const issuedAudit = await prismaUnscoped.auditLog.findFirstOrThrow({
      where: { action: "bootstrap.recovery_issued", entityId: owner.userId },
      orderBy: { createdAt: "desc" },
    });
    expect(issuedAudit.actorId).toBeNull();
    expect(issuedAudit.metadata).not.toContain("reset-password?token=");

    const firstToken = new URL(first.url).searchParams.get("token");
    expect(firstToken).toBeTruthy();

    // A second run is the rotation path: the previous one-hour link must stop
    // working and the replacement link must be usable once.
    const second = await runRecovery();
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("previous recovery link was rotated");
    const secondToken = new URL(second.url).searchParams.get("token");
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);

    const oldReset = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { token: firstToken, newPassword: NEW_PASSWORD },
    });
    expect(oldReset.status).toBe(400);

    // An expired recovery link is not reusable. The next rotation issues a
    // fresh link because the expired row is removed by the reset attempt.
    await prismaUnscoped.passwordResetLink.update({
      where: { userId: owner.userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expiredReset = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { token: secondToken, newPassword: NEW_PASSWORD },
    });
    expect(expiredReset.status).toBe(400);

    const third = await runRecovery();
    expect(third.code).toBe(0);
    const thirdToken = new URL(third.url).searchParams.get("token");
    expect(thirdToken).toBeTruthy();
    expect(thirdToken).not.toBe(secondToken);

    const reset = await request(null, "/api/account/reset-password", {
      method: "POST",
      json: { token: thirdToken, newPassword: NEW_PASSWORD },
    });
    expect(reset.status).toBe(200);

    const recovered = await login(OWNER, NEW_PASSWORD);
    const blocked = await request(recovered, "/api/contacts");
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("BOOTSTRAP_SETUP_REQUIRED");

    await enableMfa(recovered, NEW_PASSWORD);
    const allowed = await request(recovered, "/api/contacts");
    expect(allowed.status).toBe(200);

    const completedAudit = await prismaUnscoped.auditLog.findFirst({
      where: { action: "bootstrap.setup_completed", entityId: owner.userId },
    });
    expect(completedAudit).toBeTruthy();
  });

  it("refuses recovery while another active Super Admin exists", async () => {
    const secondAdmin = await prismaUnscoped.user.create({
      data: {
        workspaceId,
        name: "Second Super Admin",
        email: `second.${Date.now().toString(36)}@example.test`,
        role: "super_admin",
        emailVerified: true,
      },
    });
    const userCount = await prismaUnscoped.user.count();
    const result = await runRecoveryRaw();
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Another active Super Admin");
    expect(await prismaUnscoped.user.count()).toBe(userCount);
    expect(
      await prismaUnscoped.user.count({
        where: { workspaceId, role: "super_admin", disabledAt: null },
      }),
    ).toBe(2);
    const refusedAudit = await prismaUnscoped.auditLog.findFirst({
      where: { action: "bootstrap.recovery_refused", entityId: owner.userId },
    });
    expect(refusedAudit).toBeTruthy();
    await prismaUnscoped.user.delete({ where: { id: secondAdmin.id } });
  });

  it("reactivates the bound owner without creating another account and re-binds a legacy row", async () => {
    await prismaUnscoped.user.update({
      where: { id: owner.userId },
      data: { disabledAt: new Date() },
    });
    // Completed rows created before adminUserId existed must still resolve
    // their single owning Super Admin by the operator-supplied email.
    await prismaUnscoped.instanceBootstrap.update({
      where: { id: "instance" },
      data: { adminUserId: null },
    });
    const userCount = await prismaUnscoped.user.count();
    const recovery = await runRecovery();
    expect(recovery.code).toBe(0);
    expect(recovery.stdout).toContain("reactivated");

    const row = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: owner.userId },
      select: { disabledAt: true, role: true, bootstrapSetupRequired: true },
    });
    expect(row.disabledAt).toBeNull();
    expect(row.role).toBe("super_admin");
    expect(row.bootstrapSetupRequired).toBe(true);
    const bootstrap = await prismaUnscoped.instanceBootstrap.findUniqueOrThrow({
      where: { id: "instance" },
      select: { adminUserId: true },
    });
    expect(bootstrap.adminUserId).toBe(owner.userId);
    expect(await prismaUnscoped.user.count()).toBe(userCount);
    expect(
      await prismaUnscoped.user.count({
        where: { workspaceId, role: "super_admin", disabledAt: null },
      }),
    ).toBe(1);
  });
});
