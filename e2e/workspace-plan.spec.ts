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

async function planId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch("/api/entitlements");
    const body = (await response.json()) as { plan: { id: string } };
    return body.plan.id;
  });
}

test("Super Admin can view and change the workspace plan", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await login(page);

  try {
    await page.goto("/settings#plan");
    await expect(page.getByRole("heading", { name: "Workspace plan", exact: true })).toBeVisible();
    await expect(page.locator(".settings-card").filter({ hasText: "Current plan" })).toContainText("Growth");

    const select = page.getByLabel("Workspace plan");
    await select.selectOption("core");
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect(page.getByText("Workspace plan changed to Core.")).toBeVisible();
    await expect.poll(() => planId(page)).toBe("core");
    await expect(page.locator(".rail").getByRole("link", { name: "Sequences", exact: true })).toHaveCount(0);

    await select.selectOption("growth");
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect(page.getByText("Workspace plan changed to Growth.")).toBeVisible();
    await expect.poll(() => planId(page)).toBe("growth");
    await expect(page.locator(".rail").getByRole("link", { name: "Sequences", exact: true })).toBeVisible();
  } finally {
    await page
      .evaluate(async () => {
        const current = await fetch("/api/settings/plan");
        const body = (await current.json()) as { current: { plan: { id: string } } };
        if (body.current.plan.id !== "growth") {
          await fetch("/api/settings/plan", {
            method: "PUT",
            headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
            body: JSON.stringify({ planId: "growth" }),
          });
        }
      })
      .catch(() => undefined);
  }
});
