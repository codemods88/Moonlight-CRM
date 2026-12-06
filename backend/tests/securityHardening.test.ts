import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prismaUnscoped } from "../src/lib/prisma";
import { consumeRateLimit, resetRateLimits } from "../src/lib/rateLimit";
import { toCsv } from "../src/lib/csv";
import { toCsv as toListCsv } from "../src/lib/list";
import { requestLogPath } from "../src/lib/requestLog";
import { getTestServer, login, ORIGIN, request } from "./helpers";

const previousCap = process.env.SESSION_MAX_ACTIVE;
const distDir = join(process.cwd(), "dist");
const distIndex = join(distDir, "index.html");
let previousIndex: Buffer | null = null;
let createdDist = false;
let createdIndex = false;

beforeAll(() => {
  if (existsSync(distIndex)) {
    previousIndex = readFileSync(distIndex);
    return;
  }
  createdDist = !existsSync(distDir);
  createdIndex = true;
  mkdirSync(distDir, { recursive: true });
  writeFileSync(distIndex, "<!doctype html><html><body>Portal static fixture</body></html>");
});

afterAll(() => {
  if (previousIndex !== null) {
    writeFileSync(distIndex, previousIndex);
  } else if (createdIndex) {
    rmSync(distIndex, { force: true });
    if (createdDist) rmSync(distDir, { recursive: true, force: true });
  }
});

afterEach(async () => {
  if (previousCap === undefined) delete process.env.SESSION_MAX_ACTIVE;
  else process.env.SESSION_MAX_ACTIVE = previousCap;
  await resetRateLimits();
});

afterAll(async () => {
  if (previousCap === undefined) delete process.env.SESSION_MAX_ACTIVE;
  else process.env.SESSION_MAX_ACTIVE = previousCap;
});

describe("public portal page privacy", () => {
  it("sets no-store, no-referrer and noindex on the production static portal page", async () => {
    const response = await request(null, "/portal/quote/review-check");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });
});

describe("cookie mutation protection", () => {
  it("rejects a cookie-authenticated mutation without the CSRF header", async () => {
    const session = await login("dana.whitfield@brightwavesolar.example");
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/contacts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: session.cookie,
      },
      body: JSON.stringify({ firstName: "No", lastName: "Header" }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code?: string }).code).toBe("CSRF_REQUIRED");

    const allowed = await request(session, "/api/contacts", {
      method: "POST",
      json: {
        firstName: "With",
        lastName: "Header",
        email: `csrf.${Date.now()}@example.test`,
      },
    });
    expect(allowed.status).toBe(201);
    const body = (await allowed.json()) as { record: { id: string } };
    await request(session, `/api/contacts/${body.record.id}`, { method: "DELETE" });
  });
});

describe("CSV formula protection", () => {
  it("neutralises formula-leading text but leaves numbers untouched", () => {
    expect(toCsv([{ key: "name", label: "Name" }], [{ name: "=HYPERLINK(\"https://evil\")" }])).toContain(
      "'=HYPERLINK",
    );
    expect(toCsv([{ key: "amount", label: "Amount" }], [{ amount: -5 }])).toContain("\n-5\r\n");
    expect(toListCsv(["Name"], [["+cmd"]])).toContain("'+cmd");
  });
});

describe("request log secret redaction", () => {
  it("removes portal and calendar bearer tokens from logged paths", () => {
    expect(requestLogPath("/api/portal/quotes/secret-token")).toBe("/api/portal/quotes/[redacted]");
    expect(requestLogPath("/api/portal/invoices/secret-token/pdf")).toBe(
      "/api/portal/invoices/[redacted]/pdf",
    );
    expect(requestLogPath("/api/calendar/feed/secret-token.ics")).toBe(
      "/api/calendar/feed/[redacted]",
    );
    expect(requestLogPath("/portal/quote/secret-token")).toBe("/portal/quote/[redacted]");
    expect(requestLogPath("/portal/invoice/secret-token")).toBe("/portal/invoice/[redacted]");
    expect(requestLogPath("/api/portal/quotes")).toBe("/api/portal/quotes");
  });
});

describe("shared abuse limits", () => {
  it("counts a bucket in the database across consumers", async () => {
    const key = `test:${crypto.randomUUID()}`;
    expect((await consumeRateLimit(key, 2, 60_000)).ok).toBe(true);
    expect((await consumeRateLimit(key, 2, 60_000)).ok).toBe(true);
    const blocked = await consumeRateLimit(key, 2, 60_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    const row = await prismaUnscoped.rateLimitBucket.findUnique({ where: { key } });
    expect(row?.count).toBe(3);
  });
});

describe("concurrent session cap", () => {
  it("revokes the oldest sessions above the cap and reports last use", async () => {
    process.env.SESSION_MAX_ACTIVE = "2";
    const email = "dana.whitfield@brightwavesolar.example";
    await login(email);
    await login(email);
    const third = await login(email);

    const sessions = await prismaUnscoped.session.findMany({
      where: { userId: third.userId },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    expect(sessions.length).toBeLessThanOrEqual(2);

    const listed = await request(third, "/api/account/sessions");
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      sessions: { id: string; lastActiveAt: string; current: boolean }[];
    };
    expect(body.sessions.length).toBeLessThanOrEqual(2);
    expect(body.sessions.some((row) => row.current)).toBe(true);
    expect(body.sessions.every((row) => typeof row.lastActiveAt === "string")).toBe(true);
  });
});
