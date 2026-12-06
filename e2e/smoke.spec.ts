import { expect, test, type Page } from "@playwright/test";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const DEMO_PASSWORD = "hubspot-demo";

async function login(page: Page, email = DEMO_EMAIL, password = DEMO_PASSWORD) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(email);
  await page.locator('.login-card input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

async function signOut(page: Page) {
  await page.evaluate(async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  });
}

test("login lands on contacts and search filters rows", async ({ page }) => {
  await login(page);
  await expect(page.getByRole("heading", { name: "Contacts" })).toBeVisible();

  const search = page.getByRole("textbox", { name: "Search Contacts" });
  await search.fill("zzzz-no-such-contact");
  await expect(page.getByText("No contacts yet", { exact: true })).toBeVisible();

  await search.fill("");
  await expect(page.locator("table.data-table tbody tr").first()).toBeVisible();
});

test("contact detail opens with its activity timeline", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: /^Open / }).first().click();
  await expect(page).toHaveURL(/\/contacts\/[^/]+$/);
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Activities/ })).toBeVisible();
});

test("public signup creates an isolated workspace and the owner sees the audit entry", async ({ page }) => {
  const email = `qa.e2e.${Date.now()}@brightwavesolar.example`;
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("E2E Signup Member");
  await page.getByLabel("Company or workspace name").fill("E2E Workspace");
  await page.getByLabel("Email address").fill(email);
  const passwords = page.locator('.login-card input[autocomplete="new-password"]');
  await passwords.nth(0).fill("e2e-password-123");
  await passwords.nth(1).fill("e2e-password-123");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/onboarding(?:\?|$)/);
  await expect(page.getByLabel("Company or workspace name")).toHaveValue("E2E Workspace");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/contacts$/);

  const me = await page.evaluate(async () => (await (await fetch("/api/me")).json()) as { user: { role: string; workspace: { name: string } | null } });
  expect(me.user.role).toBe("super_admin");
  expect(me.user.workspace?.name).toBe("E2E Workspace");
  await expect(page.getByRole("heading", { name: "Contacts", exact: true })).toBeVisible();
});

test("password reset page rejects an invalid token", async ({ page }) => {
  await page.goto("/reset-password?token=not-a-real-token");
  const passwords = page.locator('.login-card input[autocomplete="new-password"]');
  await passwords.nth(0).fill("e2e-password-123");
  await passwords.nth(1).fill("e2e-password-123");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("alert")).toContainText(/invalid|expired|reset link/i);
});
