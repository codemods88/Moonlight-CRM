import { expect, test, type Page } from "@playwright/test";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const DEMO_PASSWORD = "hubspot-demo";

async function login(page: Page) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(DEMO_EMAIL);
  await page.locator('.login-card input[type="password"]').fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

async function restoreDefaults(page: Page) {
  await page.evaluate(async () => {
    const response = await fetch("/api/settings/workspace", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
      body: JSON.stringify({ currency: "USD", brandColor: "#FF7A59" }),
    });
    if (!response.ok) throw new Error(`Preference cleanup failed: ${response.status}`);
  });
}

test("super admin can save branding and display currency preferences", async ({ page }) => {
  await login(page);
  await page.goto("/settings#preferences");
  await expect(page.getByRole("heading", { name: "Workspace preferences" })).toBeVisible();
  const currency = page.getByRole("combobox", { name: /^Currency/ }).first();
  await expect(currency).toBeEnabled();

  try {
    await currency.selectOption("EUR");
    await page.getByLabel("Workspace brand color hex value").fill("#123ABC");

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Save preferences" }).click();
    await expect(page.getByText("Workspace preferences saved.")).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue("--orange").trim().toLowerCase(),
        ),
      )
      .toBe("#123abc");

    await page.goto("/deals");
    await expect(page.locator("body")).toContainText("€");
  } finally {
    await restoreDefaults(page);
  }
});
