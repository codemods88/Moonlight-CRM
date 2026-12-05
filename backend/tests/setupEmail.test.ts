import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login } from "./helpers";

const outbox = mkdtempSync(join(tmpdir(), "moonlight-setup-email-"));

beforeAll(async () => {
  delete process.env.SMTP_URL;
  process.env.EMAIL_OUTBOX_DIR = outbox;
  await getTestServer();
});

afterAll(() => {
  delete process.env.EMAIL_OUTBOX_DIR;
  rmSync(outbox, { recursive: true, force: true });
});

describe("email delivery readiness", () => {
  it("lets an administrator write a test message to the configured outbox", async () => {
    const admin = await login("dana.whitfield@brightwavesolar.example");
    const result = await apiJson<{ ok: boolean; mode: string; delivered: boolean }>(
      admin,
      "/api/settings/test-email",
      { method: "POST", json: {} },
    );
    expect(result).toMatchObject({ ok: true, mode: "outbox", delivered: false });
    expect(readdirSync(outbox).length).toBe(1);
  });
});
