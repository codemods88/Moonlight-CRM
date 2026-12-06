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

async function setPlan(page: Page, planId: "core" | "growth") {
  const result = await page.evaluate(async (id) => {
    const response = await fetch("/api/settings/plan", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
      body: JSON.stringify({ planId: id }),
    });
    return { status: response.status };
  }, planId);
  expect(result.status).toBe(200);
}

async function setSendMode(page: Page, sendMode: "approval" | "automatic") {
  await page.evaluate(async (mode) => {
    await fetch("/api/mailboxes/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
      body: JSON.stringify({ sendMode: mode }),
    });
  }, sendMode);
}

test("Core hides Mail Operations but keeps basic mailbox settings", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await login(page);

  await setPlan(page, "core");
  await page.goto("/contacts");

  try {
    const rail = page.locator(".rail");
    await expect(rail.getByRole("link", { name: "Sequences", exact: true })).toHaveCount(0);

    await page.goto("/sequences");
    await expect(page.getByRole("heading", { name: "Upgrade to Growth to unlock this area" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create sequence" })).toHaveCount(0);

    await page.goto("/settings#mailboxes");
    await expect(page.getByRole("heading", { name: "Mailboxes", exact: true })).toBeVisible();
    await expect(page.locator(".info-box")).toContainText("require the Growth plan");

    for (const label of [
      "Default access for new mailboxes",
      "Message retention (days)",
      "Data-loss rules",
      "Suppression list",
      "Quarantined messages",
      "Quarantined attachments",
      "Access",
      "History",
      "Deliverability",
      "Export",
    ]) {
      await expect(page.getByText(label, { exact: true })).toHaveCount(0);
    }

    const sendMode = page.getByLabel("Mailbox sending mode");
    await expect(sendMode).toBeVisible();
    await sendMode.selectOption("automatic");
    await expect(page.getByText("Outbound email will send automatically.")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const response = await fetch("/api/mailboxes");
          return ((await response.json()) as { sendMode: string }).sendMode;
        }),
      )
      .toBe("automatic");

    await sendMode.selectOption("approval");
    await expect(page.getByText("Outbound email now needs approval.")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const response = await fetch("/api/mailboxes");
          return ((await response.json()) as { sendMode: string }).sendMode;
        }),
      )
      .toBe("approval");
  } finally {
    await setSendMode(page, "approval").catch(() => undefined);
    await setPlan(page, "growth").catch(() => undefined);
  }
});
