import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import {
  BootstrapClaimLostError,
  claimWorkspaceBootstrap,
  failWorkspaceBootstrap,
  finalizeWorkspaceBootstrap,
  instanceBootstrapState,
} from "../src/lib/workspaceBootstrap";
import { getTestServer, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const run = Date.now().toString(36);

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.SETUP_TOKEN;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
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
    body: JSON.stringify({ name: "Finalization", email, password: "bootstrap-pass-123" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("bootstrap finalization", () => {
  it("does not let a delayed claim owner finalize over a newer claim", async () => {
    const oldToken = await claimWorkspaceBootstrap();
    expect(oldToken).toBeTruthy();
    await prismaUnscoped.instanceBootstrap.update({
      where: { id: "instance" },
      data: { claimExpiresAt: new Date(Date.now() - 1000) },
    });
    const newToken = await claimWorkspaceBootstrap();
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(oldToken);

    await expect(
      prismaUnscoped.$transaction((tx) =>
        finalizeWorkspaceBootstrap(tx, oldToken!, "missing-workspace"),
      ),
    ).rejects.toBeInstanceOf(BootstrapClaimLostError);
    expect((await instanceBootstrapState())?.claimToken).toBe(newToken);
    await failWorkspaceBootstrap(newToken!, new Error("test release"));
  });

  it("rolls back a duplicate workspace and leaves no orphan", async () => {
    const email = `finalization.${run}@example.test`;
    const session = await signup(email);
    await markEmailVerified(email);

    const responses = await Promise.all([
      request(session, "/api/workspaces", { method: "POST", json: { name: "Duplicate One" } }),
      request(session, "/api/workspaces", { method: "POST", json: { name: "Duplicate Two" } }),
    ]);
    expect(responses.map((response) => response.status).filter((status) => status === 201)).toHaveLength(1);
    expect(responses.map((response) => response.status).filter((status) => status === 409)).toHaveLength(1);
    expect(await prismaUnscoped.workspace.count()).toBe(1);
    const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { email } });
    expect(user.workspaceId).toBeTruthy();
    expect(
      await prismaUnscoped.user.count({ where: { workspaceId: user.workspaceId! } }),
    ).toBe(1);
  });
});
