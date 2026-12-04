import { expect, test } from "@playwright/test";

test("dialogs trap focus and return it to the trigger on Escape", async ({ page }) => {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill("dana.whitfield@brightwavesolar.example");
  await page.locator('.login-card input[type="password"]').fill("hubspot-demo");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);

  await page.goto("/settings");
  await page.getByRole("button", { name: "Demo data", exact: true }).first().click();
  const trigger = page.getByRole("button", { name: "Reset demo data", exact: true }).first();
  await trigger.focus();
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "Reset demo data?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(":focus")).toHaveCount(1);

  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
