import { afterAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, request } from "./helpers";

afterAll(async () => {
  await getTestServer();
});

describe("operational endpoints", () => {
  it("reports a live database in the health check", async () => {
    const body = await apiJson<{ ok: boolean; app: string; db: string }>(null, "/api/health");
    expect(body).toEqual({ ok: true, app: "Moonlight CRM", db: "ok" });
  });

  it("echoes a valid request id and generates one when absent or malformed", async () => {
    const supplied = await request(null, "/api/health", { headers: { "X-Request-Id": "test-request-123" } });
    expect(supplied.headers.get("x-request-id")).toBe("test-request-123");

    const generated = await request(null, "/api/health");
    expect(generated.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    const malformed = await request(null, "/api/health", { headers: { "X-Request-Id": "bad id with spaces" } });
    expect(malformed.headers.get("x-request-id")).not.toBe("bad id with spaces");
  });
});
