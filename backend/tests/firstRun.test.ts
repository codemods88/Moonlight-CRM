import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { emailVerificationPolicy, emailVerificationWarnings } from "../src/lib/emailVerification";
import { apiJson, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

const run = Date.now().toString(36);

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.SETUP_TOKEN;
  process.env.REQUIRE_EMAIL_VERIFICATION = "bootstrap";
  await getTestServer();
});

afterAll(() => {
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
  delete process.env.SETUP_TOKEN;
});

afterEach(() => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  delete process.env.SETUP_TOKEN;
  process.env.REQUIRE_EMAIL_VERIFICATION = "bootstrap";
});

async function signup(email: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "First Run", email, password: "first-run-pass-123" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string; emailVerified: boolean };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("email verification policy", () => {
  it("warns for an open bootstrap, missing delivery, or explicit opt-out", () => {
    expect(emailVerificationPolicy()).toMatchObject({
      setting: "bootstrap",
      required: true,
      deliveryConfigured: false,
      setupTokenConfigured: false,
    });
    expect(emailVerificationWarnings(0).map((warning) => warning.code)).toEqual([
      "BOOTSTRAP_WORKSPACE_OPEN",
    ]);

    process.env.SETUP_TOKEN = "setup-secret";
    expect(emailVerificationWarnings(0)).toEqual([]);
    delete process.env.SETUP_TOKEN;

    expect(emailVerificationWarnings(1).map((warning) => warning.code)).toEqual([
      "EMAIL_DELIVERY_NOT_CONFIGURED",
    ]);

    process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    expect(emailVerificationWarnings(1).map((warning) => warning.code)).toEqual([
      "EMAIL_VERIFICATION_DISABLED",
    ]);

    process.env.REQUIRE_EMAIL_VERIFICATION = "true";
    expect(emailVerificationWarnings(0).map((warning) => warning.code)).toEqual([
      "EMAIL_DELIVERY_NOT_CONFIGURED",
    ]);

    process.env.REQUIRE_EMAIL_VERIFICATION = "bootstrap";
    process.env.SMTP_URL = "smtps://user:pass@smtp.example.test:465";
    expect(emailVerificationWarnings(1)).toEqual([]);
  });

  it("shows the setup warning to admins but not members", async () => {
    type Settings = { setupWarnings?: { code: string }[] };
    const admin = await login("dana.whitfield@brightwavesolar.example");
    const member = await login("priya.raman@brightwavesolar.example");

    const adminSettings = await apiJson<Settings>(admin, "/api/settings");
    const warningCodes = adminSettings.setupWarnings?.map((warning) => warning.code) ?? [];
    expect(warningCodes).toContain("EMAIL_DELIVERY_NOT_CONFIGURED");

    const memberSettings = await apiJson<Settings>(member, "/api/settings");
    expect(memberSettings.setupWarnings).toBeUndefined();
  });

  it("allows unverified workspace creation only with an explicit unsafe opt-out", async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    const session = await signup(`optout.${run}@example.test`);
    const me = await request(session, "/api/me");
    const body = (await me.json()) as {
      user: { emailVerified: boolean };
      emailVerificationRequired: boolean;
      emailVerificationPolicy: string;
    };
    expect(body.user.emailVerified).toBe(false);
    expect(body.emailVerificationRequired).toBe(false);
    expect(body.emailVerificationPolicy).toBe("disabled");

    const created = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: `Opt-out ${run}` },
    });
    expect(created.status).toBe(201);
  });

  it("blocks unverified workspace creation when verification is explicitly required", async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = "true";
    const session = await signup(`required.${run}@example.test`);
    const me = (await (await request(session, "/api/me")).json()) as {
      emailVerificationRequired: boolean;
      emailVerificationPolicy: string;
    };
    expect(me.emailVerificationRequired).toBe(true);
    expect(me.emailVerificationPolicy).toBe("required");

    const blocked = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: `Required ${run}` },
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  });
});
