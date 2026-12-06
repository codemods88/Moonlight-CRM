import { Hono } from "hono";
import { describe, expect, it } from "bun:test";
import { handleRouteError, HttpError, jsonError, type AppEnv } from "../src/lib/http";
import { errorCodeForStatus } from "../src/lib/errorCodes";
import { errorFields, redact } from "../src/lib/logger";

function testApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req-error-context");
    await next();
  });
  app.get("/forbidden", () => {
    throw new HttpError(403, "Nope.");
  });
  app.get("/custom", () => {
    throw new HttpError(429, "Slow down.", "RATE_LIMITED");
  });
  app.get("/unique", () => {
    throw new Error("Unique constraint failed on the fields: (`email`)");
  });
  app.get("/boom", () => {
    throw new Error("postgres password=super-secret");
  });
  app.get("/envelope", (c) => jsonError(c, 404, "Gone."));
  app.onError((error, c) => handleRouteError(c, error));
  return app;
}

describe("error context contract", () => {
  it("adds a stable code and request id to handled HTTP errors", async () => {
    const response = await testApp().request("/forbidden");
    expect(response.status).toBe(403);
    expect(response.headers.get("x-error-code")).toBe("FORBIDDEN");
    expect(await response.json()).toEqual({
      error: "Nope.",
      code: "FORBIDDEN",
      requestId: "req-error-context",
    });
  });

  it("preserves an explicit code and request id", async () => {
    const response = await testApp().request("/custom");
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "RATE_LIMITED", requestId: "req-error-context" });
  });

  it("turns unique constraints into a safe conflict code", async () => {
    const response = await testApp().request("/unique");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "CONFLICT", requestId: "req-error-context" });
  });

  it("does not leak an internal exception but returns a traceable reference", async () => {
    const response = await testApp().request("/boom");
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: string; code: string; requestId: string };
    expect(body).toEqual({
      error: "Something went wrong on our end. Please try again.",
      code: "INTERNAL_ERROR",
      requestId: "req-error-context",
    });
    expect(JSON.stringify(body)).not.toContain("super-secret");
  });

  it("uses the shared envelope for direct route errors", async () => {
    const response = await testApp().request("/envelope");
    expect(await response.json()).toMatchObject({ error: "Gone.", code: "NOT_FOUND", requestId: "req-error-context" });
  });

  it("redacts credential-shaped text from logs", () => {
    expect(errorFields(new Error("postgres password=super-secret"))).toMatchObject({
      errorMessage: "postgres password=[redacted]",
    });
    expect(redact({ detail: "api_key=abc123" })).toEqual({ detail: "api_key=[redacted]" });
    expect(errorFields(new Error("connect postgresql://user:pass@db.example/app"))).toMatchObject({
      errorMessage: "connect postgresql://[redacted]@db.example/app",
    });
  });

  it("maps common HTTP statuses to stable fallbacks", () => {
    expect(errorCodeForStatus(400)).toBe("VALIDATION_ERROR");
    expect(errorCodeForStatus(401)).toBe("AUTH_REQUIRED");
    expect(errorCodeForStatus(403)).toBe("FORBIDDEN");
    expect(errorCodeForStatus(404)).toBe("NOT_FOUND");
    expect(errorCodeForStatus(409)).toBe("CONFLICT");
    expect(errorCodeForStatus(429)).toBe("RATE_LIMITED");
    expect(errorCodeForStatus(500)).toBe("INTERNAL_ERROR");
    expect(errorCodeForStatus(502)).toBe("UPSTREAM_ERROR");
    expect(errorCodeForStatus(503)).toBe("SERVICE_UNAVAILABLE");
    expect(errorCodeForStatus(418)).toBe("HTTP_418");
  });
});
