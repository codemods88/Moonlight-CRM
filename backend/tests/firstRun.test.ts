import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  emailVerificationPolicy,
  emailVerificationSetupWarning,
} from "../src/lib/emailVerification";
import { apiJson, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

const run = Date.now().toString(36);

beforeAll(async () => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  process.env.REQUIRE_EMAIL_VERIFICATION = "auto";
  await getTestServer();
});

afterAll(() => {
  delete process.env.REQUIRE_EMAIL_VERIFICATION;
});

afterEach(() => {
  delete process.env.SMTP_URL;
  delete process.env.EMAIL_OUTBOX_DIR;
  process.env.REQUIRE_EMAIL_VERIFICATION = "auto";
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
    emailVerificationRequired: boolean;
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

describe("first-run onboarding", () => {
  it("warns only when auto policy has no email sender", () => {
    expect(emailVerificationPolicy()).toMatchObject({
      setting: "auto",
      required: false,
      deliveryConfigured: false,
      autoDisabled: true,
    });
    expect(emailVerificationSetupWarning()?.code).toBe("EMAIL_VERIFICATION_AUTO_DISABLED");

    process.env.REQUIRE_EMAIL_VERIFICATION = "false";
    expect(emailVerificationSetupWarning()).toBeNull();

    process.env.REQUIRE_EMAIL_VERIFICATION = "true";
    expect(emailVerificationSetupWarning()).toBeNull();

    process.env.REQUIRE_EMAIL_VERIFICATION = "auto";
    process.env.SMTP_URL = "smtps://user:pass@smtp.example.test:465";
    expect(emailVerificationPolicy().required).toBe(true);
    expect(emailVerificationSetupWarning()).toBeNull();
  });

  it("shows the setup warning to admins but not members", async () => {
    type Settings = { setupWarnings?: { code: string; title: string }[] };
    const admin = await login("dana.whitfield@brightwavesolar.example");
    const member = await login("priya.raman@brightwavesolar.example");

    const adminSettings = await apiJson<Settings>(admin, "/api/settings");
    const warningCodes = adminSettings.setupWarnings?.map((warning) => warning.code) ?? [];
    expect(warningCodes).toContain("EMAIL_VERIFICATION_AUTO_DISABLED");

    const memberSettings = await apiJson<Settings>(member, "/api/settings");
    expect(memberSettings.setupWarnings).toBeUndefined();

    process.env.REQUIRE_EMAIL_VERIFICATION = "true";
    const requiredSettings = await apiJson<Settings>(admin, "/api/settings");
    expect(requiredSettings.setupWarnings).toBeUndefined();
  });

  it("allows the first workspace when no email sender is configured", async () => {
    const email = `first.run.${run}@example.test`;
    const session = await signup(email);
    const me = await request(session, "/api/me");
    const body = (await me.json()) as {
      user: { emailVerified: boolean };
      emailVerificationRequired: boolean;
    };
    expect(body.user.emailVerified).toBe(false);
    expect(body.emailVerificationRequired).toBe(false);

    const created = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: `First Run ${run}` },
    });
    expect(created.status).toBe(201);
    const after = (await (await request(session, "/api/me")).json()) as {
      user: { role: string; workspace: { id: string } | null };
    };
    expect(after.user.role).toBe("super_admin");
    expect(after.user.workspace?.id).toBeTruthy();
  });

  it("still blocks workspace creation when verification is explicitly required", async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = "true";
    const session = await signup(`required.${run}@example.test`);
    const me = (await (await request(session, "/api/me")).json()) as {
      emailVerificationRequired: boolean;
    };
    expect(me.emailVerificationRequired).toBe(true);

    const blocked = await request(session, "/api/workspaces", {
      method: "POST",
      json: { name: `Required ${run}` },
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  });
});
