import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { enableMfa, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

const TOKEN = "owner-bound-bootstrap-token-for-tests-2026";
const OWNER = `owner.${Date.now().toString(36)}@example.test`;
const PASSWORD = "bootstrap-owner-pass-123";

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
    user: { id: string; role: string; name: string; bootstrapSetupRequired: boolean };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("owner-bound first Super Admin setup", () => {
  it("creates no default account before setup", async () => {
    expect(await prismaUnscoped.user.count()).toBe(0);
  });

  it("rejects a different email and binds the first workspace to the configured owner", async () => {
    const outsider = await signup("Not the Owner", `outsider.${Date.now().toString(36)}@example.test`);
    const outsiderMe = (await (await request(outsider, "/api/me")).json()) as {
      bootstrapOwnerRequired: boolean;
      setupTokenRequired: boolean;
    };
    expect(outsiderMe.bootstrapOwnerRequired).toBe(true);
    expect(outsiderMe.setupTokenRequired).toBe(true);

    const rejected = await request(outsider, "/api/workspaces", {
      method: "POST",
      json: { name: "Wrong Owner", setupToken: TOKEN },
    });
    expect(rejected.status).toBe(403);
    expect(((await rejected.json()) as { code?: string }).code).toBe("BOOTSTRAP_OWNER_MISMATCH");

    const owner = await signup("Real Owner", OWNER);
    const created = await request(owner, "/api/workspaces", {
      method: "POST",
      json: { name: "Owner Workspace", setupToken: TOKEN },
    });
    expect(created.status).toBe(201);

    const bootstrap = await prismaUnscoped.instanceBootstrap.findUnique({
      where: { id: "instance" },
    });
    expect(bootstrap?.adminUserId).toBe(owner.userId);
    expect(bootstrap?.setupTokenConsumedAt).toBeTruthy();
    expect(bootstrap?.workspaceId).toBeTruthy();
  });

  it("blocks every CRM route until the owner enrolls MFA", async () => {
    const owner = await prismaUnscoped.user.findUniqueOrThrow({
      where: { email: OWNER },
      select: { id: true },
    });
    const ownerSession = await login(OWNER, PASSWORD);

    const contacts = await request(ownerSession, "/api/contacts");
    expect(contacts.status).toBe(403);
    expect(((await contacts.json()) as { code?: string }).code).toBe("BOOTSTRAP_SETUP_REQUIRED");

    const settings = await request(ownerSession, "/api/settings");
    expect(settings.status).toBe(403);
    expect(((await settings.json()) as { code?: string }).code).toBe("BOOTSTRAP_SETUP_REQUIRED");

    const meBefore = (await (await request(ownerSession, "/api/me")).json()) as {
      user: { bootstrapSetupRequired: boolean; bootstrapSetupCompletedAt: string | null };
    };
    expect(meBefore.user.bootstrapSetupRequired).toBe(true);
    expect(meBefore.user.bootstrapSetupCompletedAt).toBeNull();

    await enableMfa(ownerSession, PASSWORD);

    const meAfter = (await (await request(ownerSession, "/api/me")).json()) as {
      user: { bootstrapSetupRequired: boolean; bootstrapSetupCompletedAt: string | null };
    };
    expect(meAfter.user.bootstrapSetupRequired).toBe(false);
    expect(meAfter.user.bootstrapSetupCompletedAt).toBeTruthy();

    const allowed = await request(ownerSession, "/api/contacts");
    expect(allowed.status).toBe(200);

    const row = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: owner.id },
      select: { bootstrapSetupRequired: true, bootstrapSetupCompletedAt: true },
    });
    expect(row.bootstrapSetupRequired).toBe(false);
    expect(row.bootstrapSetupCompletedAt).toBeTruthy();

    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: owner.id } } },
      select: { requireMfaForAdmins: true },
    });
    expect(workspace.requireMfaForAdmins).toBe(true);
  });
});
