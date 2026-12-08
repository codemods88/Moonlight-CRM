import { expect, test, type Page } from "@playwright/test";

const EMAIL = "dana.whitfield@brightwavesolar.example";
const PASSWORD = "hubspot-demo";

async function login(page: Page) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(EMAIL);
  await page.locator('.login-card input[type="password"]').fill(PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

const PROVIDER_STATUS = {
  plan: { id: "growth", name: "Growth", description: "Scaling sales team" },
  provider: {
    configured: true,
    model: "gpt-4o-mini",
    host: "ai.example.test",
    keySource: "workspace",
    fingerprint: "…cdef",
    lastCheck: {
      at: "2026-12-08T10:00:00.000Z",
      ok: true,
      status: 200,
      host: "ai.example.test",
      model: "gpt-4o-mini",
      error: null,
    },
    lastFailure: null,
  },
  budget: { metric: "ai.tokens", label: "AI tokens", unit: "tokens", used: 12_500, limit: 500_000, remaining: 487_500 },
  pendingProposals: 0,
};

test("Super Admin settings expose the AI provider, usage and access review", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.route("**/api/settings/ai-provider", (route) => route.fulfill({ json: PROVIDER_STATUS }));
  await page.route("**/api/settings/ai-provider/test", (route) =>
    route.fulfill({
      json: { ok: true, httpStatus: 200, host: "ai.example.test", model: "gpt-4o-mini", error: null },
    }),
  );
  await login(page);

  await page.goto("/settings#plan");
  await expect(page.getByRole("heading", { name: "Workspace plan", exact: true })).toBeVisible();
  await expect(page.getByText("Usage this month")).toBeVisible();
  await expect(page.getByRole("heading", { name: "AI provider", exact: true })).toBeVisible();
  await expect(page.getByText("Workspace secret AI_API_KEY")).toBeVisible();
  // The plan page shows a summary, not a second copy of the full card.
  await expect(page.getByLabel("Provider API key")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Test connection" })).toHaveCount(0);

  await page.getByRole("button", { name: "Manage AI provider" }).click();
  await expect(page).toHaveURL(/\/settings#ai$/);
  await expect(page.getByRole("heading", { name: "AI provider", exact: true })).toBeVisible();
  await expect(page.getByLabel("Provider API key")).toBeVisible();

  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("The provider answered correctly.")).toBeVisible();
  await expect(page.getByText("HTTP 200 · ai.example.test · gpt-4o-mini")).toBeVisible();

  await page.goto("/settings#users");
  await expect(page.getByRole("button", { name: "Export users" })).toBeVisible();

  await page.goto("/settings#workspace");
  await page.getByRole("button", { name: "Verify chain" }).click();
  await expect(page.getByText(/Chain intact across \d+ entries/)).toBeVisible();
});
