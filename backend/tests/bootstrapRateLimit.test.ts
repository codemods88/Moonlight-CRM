import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { getTestServer, ORIGIN, request } from "./helpers";

const TOKEN = "rate-limit-bootstrap-token-for-tests-2026";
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
});

describe("setup token attempts", () => {
  it("rate-limits repeated first-workspace token failures", async () => {
    const { url } = await getTestServer();
    const signup = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        name: "Rate Limit",
        email: `bootstrap-rate.${run}@example.test`,
        password: "bootstrap-pass-123",
      }),
    });
    expect(signup.status).toBe(200);
    const cookie = signup.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await request(
        { cookie, userId: "unused", role: "member", name: "Rate Limit" },
        "/api/workspaces",
        { method: "POST", json: { name: `Rate ${attempt}`, setupToken: "wrong-token" } },
      );
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 5)).toEqual([403, 403, 403, 403, 403]);
    expect(statuses[5]).toBe(429);
  });
});
