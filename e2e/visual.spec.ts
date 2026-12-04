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

test.describe("visual regression", () => {
  test.skip(process.env.VISUAL_TESTS !== "1", "Set VISUAL_TESTS=1 and generate baselines with --update-snapshots");

  test("contacts list matches its baseline", async ({ page }) => {
    await login(page);
    await expect(page.getByRole("heading", { name: "Contacts" })).toBeVisible();
    await expect(page).toHaveScreenshot("contacts.png", { fullPage: true, maxDiffPixelRatio: 0.01 });
  });

  test("workspace settings matches its baseline", async ({ page }) => {
    await login(page);
    await page.goto("/settings#workspace");
    await expect(page.getByRole("heading", { name: "Workspace" })).toBeVisible();
    await expect(page).toHaveScreenshot("settings-workspace.png", { fullPage: true, maxDiffPixelRatio: 0.01 });
  });
});
