import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const DEMO_PASSWORD = "hubspot-demo";

async function login(page: Page) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(DEMO_EMAIL);
  await page.locator('.login-card input[type="password"]').fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

async function expectNoSeriousA11yIssues(page: Page, context: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const serious = results.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
  expect(
    serious,
    `${context}: ${serious.map((violation) => `${violation.id} (${violation.impact}) — ${violation.nodes[0]?.target?.join(" ")}`).join("; ")}`,
  ).toEqual([]);
}

test("login page has no serious accessibility violations", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: /Log in/i })).toBeVisible();
  await expectNoSeriousA11yIssues(page, "login");
});

test("contacts page has no serious accessibility violations", async ({ page }) => {
  await login(page);
  await expect(page.getByRole("heading", { name: "Contacts" })).toBeVisible();
  await expectNoSeriousA11yIssues(page, "contacts");
});

test("settings page has no serious accessibility violations", async ({ page }) => {
  await login(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expectNoSeriousA11yIssues(page, "settings");
});
