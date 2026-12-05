import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const TOKEN = "verified-bootstrap-token-for-tests-2026";
const run = Date.now().toString(36);

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  process.env.SETUP_TOKEN = TOKEN;
  await getTestServer({ seed: false });
});

afterAll(() => {
  delete process.env.SETUP_TOKEN;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
});

async function signup(email: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "Verified Bootstrap", email, password: "bootstrap-pass-123" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("verified first-workspace bootstrap", () => {
  it("requires the setup token before a verified account can create the first workspace", async () => {
    const email = `verified-bootstrap.${run}@example.test`;
    const session = await signup(email);
    await markEmailVerified(email);

    const me = (await (await request(session, "/api/me")).json()) as {
      user: { emailVerified: boolean };
      setupTokenRequired: boolean;
      firstWorkspace: boolean;
      bootstrapInProgress: boolean;
    };
    expect(me.user.emailVerified).toBe(true);
    expect(me.firstWorkspace).toBe(true);
    expect(me.setupTokenRequired).toBe(true);
    expect(me.bootstrapInProgress).toBe(false);

    const missing = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: "Verified Missing" },
    });
    expect(missing.status).toBe(403);
    expect(((await missing.json()) as { code?: string }).code).toBe("SETUP_TOKEN_REQUIRED");

    const created = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: "Verified Bootstrap Workspace", setupToken: TOKEN },
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { workspace: { id: string } };

    const bootstrap = await prismaUnscoped.instanceBootstrap.findUnique({
      where: { id: "instance" },
    });
    expect(bootstrap?.status).toBe("completed");
    expect(bootstrap?.workspaceId).toBe(body.workspace.id);
    expect(bootstrap?.claimToken).toBeNull();
    expect(await prismaUnscoped.workspace.count()).toBe(1);
  });
});
