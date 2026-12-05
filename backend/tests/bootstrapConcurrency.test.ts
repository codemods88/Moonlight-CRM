import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { claimWorkspaceBootstrap, failWorkspaceBootstrap } from "../src/lib/workspaceBootstrap";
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

async function signup(label: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      name: `Bootstrap ${label}`,
      email: `bootstrap.${label}.${run}@example.test`,
      password: "bootstrap-pass-123",
    }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("first-workspace concurrency", () => {
  it("claims the bootstrap state atomically", async () => {
    const claims = await Promise.all([claimWorkspaceBootstrap(), claimWorkspaceBootstrap()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const token = claims.find((claim): claim is string => Boolean(claim));
    if (token) await failWorkspaceBootstrap(token, new Error("test release"));
  });

  it("makes a verified first-workspace request take the claim too", async () => {
    const verified = await signup("verified");
    await markEmailVerified(`bootstrap.verified.${run}@example.test`);
    const held = await claimWorkspaceBootstrap();
    expect(held).toBeTruthy();
    const me = (await (await request(verified, "/api/me")).json()) as {
      bootstrapInProgress: boolean;
    };
    expect(me.bootstrapInProgress).toBe(true);
    const blocked = await request(verified, "/api/workspaces", {
      method: "POST",
      json: { name: "Verified First" },
    });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { code?: string }).code).toBe(
      "WORKSPACE_BOOTSTRAP_IN_PROGRESS",
    );
    if (held) await failWorkspaceBootstrap(held, new Error("test release"));
  });

  it("lets only one unverified request create the first workspace", async () => {
    const [first, second] = await Promise.all([signup("one"), signup("two")]);
    const responses = await Promise.all([
      request(first, "/api/workspaces", { method: "POST", json: { name: "Concurrent One" } }),
      request(second, "/api/workspaces", { method: "POST", json: { name: "Concurrent Two" } }),
    ]);
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 403 || status === 409)).toHaveLength(1);
    expect(await prismaUnscoped.workspace.count()).toBe(1);

    const [meFirst, meSecond] = await Promise.all([
      (await request(first, "/api/me")).json() as Promise<{ user: { workspace: { id: string } | null } }>,
      (await request(second, "/api/me")).json() as Promise<{ user: { workspace: { id: string } | null } }>,
    ]);
    expect([meFirst.user.workspace, meSecond.user.workspace].filter(Boolean)).toHaveLength(1);
  });
});
