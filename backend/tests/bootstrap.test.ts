import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { enableMfa, getTestServer, ORIGIN, request, type Session } from "./helpers";

const TOKEN = "setup-token-for-bootstrap-tests-2026";

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  process.env.SETUP_TOKEN = TOKEN;
  // Start from an empty instance so the first-workspace path is exercised.
  await getTestServer({ seed: false });
});

afterAll(() => {
  delete process.env.SETUP_TOKEN;
  delete process.env.BOOTSTRAP_ADMIN_EMAIL;
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
});

async function signup(email: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "Bootstrap QA", email, password: "bootstrap-pass-123" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string; emailVerified: boolean };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("first-workspace bootstrap", () => {
  it("requires the setup token for the first workspace and then closes the bypass", async () => {
    const first = await signup(`bootstrap.${Date.now()}@example.test`);
    const firstMe = (await (await request(first, "/api/me")).json()) as {
      user: { emailVerified: boolean };
      emailVerificationRequired: boolean;
      emailVerificationPolicy: string;
      setupTokenRequired: boolean;
    };
    expect(firstMe.user.emailVerified).toBe(false);
    expect(firstMe.emailVerificationRequired).toBe(false);
    expect(firstMe.emailVerificationPolicy).toBe("bootstrap");
    expect(firstMe.setupTokenRequired).toBe(true);

    const missing = await request(first, "/api/workspaces", {
      method: "POST",
      json: { name: "Bootstrap Missing" },
    });
    expect(missing.status).toBe(403);
    expect(((await missing.json()) as { code?: string }).code).toBe("SETUP_TOKEN_REQUIRED");

    const wrong = await request(first, "/api/workspaces", {
      method: "POST",
      json: { name: "Bootstrap Wrong", setupToken: "not-the-token" },
    });
    expect(wrong.status).toBe(403);

    const created = await request(first, "/api/workspaces", {
      method: "POST",
      json: { name: "Bootstrap Workspace", setupToken: TOKEN },
    });
    expect(created.status).toBe(201);

    // The first Super Admin is gated until mandatory MFA is enrolled.
    await enableMfa(first, "bootstrap-pass-123");

    const settings = (await (await request(first, "/api/settings")).json()) as {
      setupWarnings?: { code: string }[];
    };
    expect(settings.setupWarnings?.map((warning) => warning.code)).toContain(
      "EMAIL_DELIVERY_NOT_CONFIGURED",
    );

    const second = await signup(`after-bootstrap.${Date.now()}@example.test`);
    const secondMe = (await (await request(second, "/api/me")).json()) as {
      emailVerificationRequired: boolean;
      setupTokenRequired: boolean;
    };
    expect(secondMe.emailVerificationRequired).toBe(true);
    expect(secondMe.setupTokenRequired).toBe(false);

    const blocked = await request(second, "/api/workspaces", {
      method: "POST",
      json: { name: "Bootstrap Second" },
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  });

  it("allows later workspaces only with the explicit unsafe opt-out", async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    const session = await signup(`open-signup.${Date.now()}@example.test`);
    const me = (await (await request(session, "/api/me")).json()) as {
      emailVerificationPolicy: string;
      emailVerificationRequired: boolean;
    };
    expect(me.emailVerificationPolicy).toBe("disabled");
    expect(me.emailVerificationRequired).toBe(false);

    const created = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: "Open Workspace" },
    });
    expect(created.status).toBe(201);
  });
});
