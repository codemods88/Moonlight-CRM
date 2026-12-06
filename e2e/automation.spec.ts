import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const EMAIL = "dana.whitfield@brightwavesolar.example";
const PASSWORD = "hubspot-demo";

type Received = { path: string; body: string; signature: string | null; delivery: string | null };
const received: Received[] = [];
let receiver: Server;
let receiverPort = 0;

function header(value: string | string[] | undefined): string | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

async function login(page: Page) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(EMAIL);
  await page.locator('.login-card input[type="password"]').fill(PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

async function setPlan(page: Page, planId: "core" | "growth") {
  const status = await page.evaluate(async (id) => {
    const response = await fetch("/api/settings/plan", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
      body: JSON.stringify({ planId: id }),
    });
    return response.status;
  }, planId);
  expect(status).toBe(200);
}

test.beforeAll(async () => {
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      received.push({
        path: req.url ?? "",
        body: Buffer.concat(chunks).toString("utf8"),
        signature: header(req.headers["x-moonlight-signature"]),
        delivery: header(req.headers["x-moonlight-delivery"]),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    receiver.once("error", reject);
    receiver.listen(0, "127.0.0.1", () => resolve());
  });
  receiverPort = (receiver.address() as AddressInfo).port;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
});

test("shows and retries a dead fanout job from Automation settings", async ({ page }) => {
  test.setTimeout(60_000);
  process.env.DATABASE_URL = `file:${path.resolve("backend/prisma/e2e.db")}`;
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient();
  const workspace = await db.workspace.findFirstOrThrow();
  const eventId = `preview-dead-${Date.now()}`;
  const job = await db.job.create({
    data: {
      workspaceId: workspace.id,
      type: "webhook.fanout",
      payload: JSON.stringify({ eventId }),
      idempotencyKey: `event:${eventId}`,
      status: "dead",
      attempts: 5,
      maxAttempts: 5,
      lastError: "simulated dispatch failure",
      finishedAt: new Date(),
    },
  });

  try {
    await login(page);
    await page.goto("/settings#automation");

    const stuckCard = page.locator(".settings-card").filter({ hasText: "Stuck event dispatch" });
    await expect(stuckCard).toBeVisible();
    await expect(stuckCard).toContainText(eventId);
    const retry = stuckCard.getByRole("button", { name: `Retry event dispatch ${eventId}` });
    await expect(retry).toBeVisible();

    await retry.click();
    await expect(page.getByText("Event dispatch re-queued.")).toBeVisible();
    await expect(page.locator(".settings-card").filter({ hasText: "Stuck event dispatch" })).toHaveCount(0);

    const row = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).not.toBe("dead");
    expect(row.attempts).toBeLessThanOrEqual(1);
  } finally {
    await db.job.deleteMany({ where: { id: job.id } });
    await db.$disconnect();
  }
});

test("Growth manages automation destinations and calendar, Core only shows the upgrade notice", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 1200 });
  await login(page);
  const destinationName = `E2E webhook ${Date.now()}`;

  try {
    await page.goto("/settings#automation");
    await expect(page.getByRole("heading", { name: "Event destinations" })).toBeVisible();

    await page.getByLabel("Destination name").fill(destinationName);
    await page.getByLabel("Destination URL").fill(`http://127.0.0.1:${receiverPort}/hook`);
    await page.getByRole("button", { name: "Add destination" }).click();
    await expect(page.getByText("Destination added.")).toBeVisible();

    const secretPanel = page.getByRole("alert");
    await expect(secretPanel).toContainText(destinationName);
    await expect(page.getByLabel("Webhook signing secret")).toHaveValue(/^.+$/);
    await secretPanel.getByRole("button", { name: "Done" }).click();

    const endpointRow = page.locator(".recent-activity").filter({ hasText: destinationName });
    await expect(endpointRow).toBeVisible();
    await endpointRow.getByRole("button", { name: "Test", exact: true }).click();
    await expect(page.getByText("Test delivery accepted.")).toBeVisible();

    const deliveries = page.locator(".settings-card").filter({
      has: page.getByRole("heading", { name: "Recent deliveries" }),
    });
    await expect(deliveries).toContainText("succeeded");
    await expect(deliveries).toContainText("ping");
    await expect.poll(() => received.length).toBe(1);
    expect(received[0]?.path).toBe("/hook");
    expect(received[0]?.delivery).toBeTruthy();
    expect(received[0]?.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(JSON.parse(received[0]!.body)).toMatchObject({ type: "ping" });

    await page.getByRole("button", { name: "Create feed URL" }).click();
    await expect(page.getByText("Calendar feed ready. Copy the URL into your calendar app.")).toBeVisible();
    const feedUrl = await page.getByLabel("Calendar feed URL").inputValue();
    expect(feedUrl).toContain("/api/calendar/feed/");
    const feed = await page.request.get(feedUrl);
    expect(feed.status()).toBe(200);
    expect(feed.headers()["content-type"] ?? "").toContain("text/calendar");
    const ics = await feed.text();
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");

    await setPlan(page, "core");
    // Same-URL hash navigation does not reload the document, so force a fresh
    // entitlement fetch before checking the gated section.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Automation & integrations" })).toBeVisible();
    await expect(page.locator(".info-box")).toContainText(/move this workspace to Growth or Scale/i);
    for (const heading of ["Event destinations", "Durable job queue", "Recent deliveries", "Calendar feed"]) {
      await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
    }
    await expect(page.getByRole("button", { name: "Add destination" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create feed URL" })).toHaveCount(0);
  } finally {
    await setPlan(page, "growth").catch(() => undefined);
    await page
      .evaluate(async (name) => {
        const headers = { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" };
        const overview = (await (await fetch("/api/automation")).json()) as {
          endpoints?: { id: string; name: string }[];
        };
        const endpoint = overview.endpoints?.find((row) => row.name === name);
        if (endpoint) {
          await fetch(`/api/automation/endpoints/${endpoint.id}`, { method: "DELETE", headers });
        }
        await fetch("/api/automation/calendar", { method: "DELETE", headers });
      }, destinationName)
      .catch(() => undefined);
  }
});
