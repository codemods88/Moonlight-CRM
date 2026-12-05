import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer, ORIGIN, request } from "./helpers";

const outbox = mkdtempSync(join(tmpdir(), "moonlight-email-"));
const email = `verify.${Date.now().toString(36)}@brightwavesolar.example`;
const password = "verify-pass-123";
let cookie = "";

beforeAll(async () => {
  process.env.EMAIL_OUTBOX_DIR = outbox;
  await getTestServer();
});

afterAll(() => {
  delete process.env.EMAIL_OUTBOX_DIR;
  rmSync(outbox, { recursive: true, force: true });
});

function session() {
  return { cookie, userId: "", role: "member", name: "Verify QA" };
}

async function latestVerificationUrl(): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const files = readdirSync(outbox).sort();
    for (const file of files.reverse()) {
      const message = JSON.parse(readFileSync(join(outbox, file), "utf8")) as {
        to: string;
        text: string;
      };
      if (message.to.toLowerCase() !== email) continue;
      const match = message.text.match(/https?:\/\/\S+/);
      if (match) return match[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("No verification email was captured.");
}

describe("email verification", () => {
  it("blocks workspace creation until the captured link is opened", async () => {
    const { url } = await getTestServer();
    const signup = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ name: "Verify QA", email, password }),
    });
    expect(signup.status).toBe(200);
    cookie = signup.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");

    const blocked = await request(session(), "/api/workspaces", {
      method: "POST",
      json: { name: "Blocked Workspace" },
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("EMAIL_VERIFICATION_REQUIRED");

    const verificationUrl = new URL(await latestVerificationUrl());
    // The auth config uses the public app origin; the test listener is on a
    // random loopback port, so keep the signed token but target this server.
    verificationUrl.protocol = new URL(url).protocol;
    verificationUrl.host = new URL(url).host;
    const verified = await fetch(verificationUrl, { redirect: "manual" });
    expect([200, 302, 303]).toContain(verified.status);

    const row = await prismaUnscoped.user.findUniqueOrThrow({
      where: { email },
      select: { emailVerified: true },
    });
    expect(row.emailVerified).toBe(true);

    const created = await request(session(), "/api/workspaces", {
      method: "POST",
      json: { name: "Verified Workspace" },
    });
    expect(created.status).toBe(201);
  });
});
