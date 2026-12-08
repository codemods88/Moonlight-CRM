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

function proposal(id: string, title: string, contactId: string | null) {
  const due = new Date(Date.now() + 86_400_000).toISOString();
  return {
    id,
    payload: {
      title,
      dueDate: due,
      dueTime: "09:30",
      type: "Call",
      priority: "High",
      contactId,
      companyId: null,
      context: {
        contactName: contactId ? "Jordan Wexler" : null,
        assigneeName: "Dana Whitfield",
      },
    },
    expiresAt: due,
  };
}

test("task-tab search menu is unclipped and dialog copy distinguishes linked records", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await login(page);

  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: {
        plan: { id: "scale", name: "Scale" },
        provider: { configured: true, model: "test-model" },
        budget: { used: 15, limit: 2_000_000, remaining: 1_999_985 },
        pendingProposals: 2,
      },
    }),
  );
  await page.route(/\/api\/ai\/proposals\?status=pending$/, (route) =>
    route.fulfill({
      json: {
        proposals: [
          proposal("proposal-linked", "Linked proposal", "seed_contact_1"),
          proposal("proposal-unlinked", "Unlinked proposal", null),
        ],
      },
    }),
  );
  await page.route(/\/api\/search/, (route) =>
    route.fulfill({
      json: {
        contacts: Array.from({ length: 5 }, (_, index) => ({
          id: `contact-${index}`,
          title: `Contact ${index + 1}`,
          subtitle: `contact${index + 1}@example.com`,
          href: `/contacts/contact-${index}`,
          meta: "Lead",
        })),
        companies: Array.from({ length: 3 }, (_, index) => ({
          id: `company-${index}`,
          title: `Company ${index + 1}`,
          subtitle: "Customer",
          href: `/companies/company-${index}`,
          meta: "$10,000",
        })),
      },
    }),
  );

  await page.goto("/copilot");
  await expect(page.getByRole("heading", { name: "AI Copilot" })).toBeVisible();
  await page.getByRole("tab", { name: "Create task" }).click();
  await page.getByRole("textbox", { name: "Search records for Copilot" }).fill("jo");
  await expect(page.locator(".copilot-search-item")).toHaveCount(8);
  await page.locator(".copilot-search-menu").evaluate((menu) => {
    menu.scrollTop = menu.scrollHeight;
  });

  const pickerLayout = await page.evaluate(() => {
    const panel = document.querySelector(".copilot-main .copilot-panel");
    const menu = document.querySelector(".copilot-search-menu");
    const items = document.querySelectorAll(".copilot-search-item");
    const last = items[items.length - 1];
    if (!panel || !menu || !last) return null;
    const panelBox = panel.getBoundingClientRect();
    const menuBox = menu.getBoundingClientRect();
    const lastBox = last.getBoundingClientRect();
    const hit = document.elementFromPoint(
      lastBox.left + lastBox.width / 2,
      lastBox.top + lastBox.height / 2,
    );
    return {
      menuExtendsBeyondPanel: menuBox.bottom > panelBox.bottom,
      lastItemHitTest: Boolean(hit && (hit === last || last.contains(hit))),
    };
  });
  expect(pickerLayout).not.toBeNull();
  expect(pickerLayout!.menuExtendsBeyondPanel).toBe(true);
  expect(pickerLayout!.lastItemHitTest).toBe(true);

  await page.locator(".copilot-panel-head .panel-title").first().click();
  await expect(page.locator(".copilot-proposal")).toHaveCount(2);

  const dialog = page.getByRole("dialog", { name: "Create this task?" });
  const unlinked = page
    .locator(".copilot-proposal")
    .filter({ has: page.locator(".copilot-proposal-title", { hasText: /^Unlinked proposal$/ }) });
  await unlinked.getByRole("button", { name: /Confirm & create task/ }).click();
  await expect(dialog).toContainText("with no linked contact or company");
  await expect(dialog).not.toContainText("links it to the record Copilot used");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const linked = page
    .locator(".copilot-proposal")
    .filter({ has: page.locator(".copilot-proposal-title", { hasText: /^Linked proposal$/ }) });
  await linked.getByRole("button", { name: /Confirm & create task/ }).click();
  await expect(dialog).toContainText("links it to the record Copilot used");
  await expect(dialog).not.toContainText("with no linked contact or company");
});

test("shows which key is in use and lets a Super Admin replace the stored key", async ({ page }) => {
  await login(page);

  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: {
        plan: { id: "scale", name: "Scale" },
        provider: {
          configured: true,
          model: "test-model",
          host: "ai.example.test",
          keySource: "workspace",
          fingerprint: "…abcd",
          lastCheck: {
            at: "2026-12-08T00:00:00.000Z",
            ok: false,
            status: 401,
            host: "ai.example.test",
            model: "test-model",
            error: "The AI provider rejected the API key (401).",
          },
          lastFailure: null,
        },
        budget: { used: 0, limit: 2_000_000, remaining: 2_000_000 },
        pendingProposals: 0,
      },
    }),
  );
  await page.route(/\/api\/ai\/proposals\?status=pending$/, (route) =>
    route.fulfill({ json: { proposals: [] } }),
  );
  await page.route("**/api/ai/test", (route) =>
    route.fulfill({
      json: { ok: true, httpStatus: 200, host: "ai.example.test", model: "test-model", error: null },
    }),
  );
  const saved: { value?: string }[] = [];
  await page.route("**/api/settings/secrets/AI_API_KEY", async (route) => {
    saved.push((await route.request().postDataJSON()) as { value?: string });
    await route.fulfill({ json: { secret: { name: "AI_API_KEY" } } });
  });

  await page.goto("/copilot");
  await expect(page.getByText("Workspace key")).toBeVisible();
  await expect(page.getByText("ai.example.test", { exact: true })).toBeVisible();
  await expect(page.getByText("…abcd")).toBeVisible();
  await expect(page.getByText(/Last check failed \(HTTP 401/)).toBeVisible();

  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(page.getByText("Provider answered HTTP 200 at ai.example.test for test-model.")).toBeVisible();

  await page.getByRole("button", { name: "Replace key" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Replace the AI provider key");
  await expect(dialog).toContainText("Saving a new key replaces it immediately");
  await dialog.getByLabel(/Provider API key/).fill("sk-replacement");
  await dialog.getByRole("button", { name: "Replace key" }).click();

  await expect(page.getByText("AI provider key replaced.")).toBeVisible();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ value: "sk-replacement" });
});

test("a Super Admin can remove the workspace key and fall back to the server key", async ({ page }) => {
  await login(page);

  let keySource: "workspace" | "environment" | null = "workspace";
  await page.route("**/api/ai/status", (route) =>
    route.fulfill({
      json: {
        plan: { id: "scale", name: "Scale" },
        provider: { configured: true, model: "test-model", host: "ai.example.test", keySource },
        budget: { used: 0, limit: 2_000_000, remaining: 2_000_000 },
        pendingProposals: 0,
      },
    }),
  );
  await page.route(/\/api\/ai\/proposals\?status=pending$/, (route) =>
    route.fulfill({ json: { proposals: [] } }),
  );
  const deleted: string[] = [];
  await page.route("**/api/settings/secrets/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    deleted.push(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    keySource = "environment";
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/copilot");
  await expect(page.getByText("Workspace key")).toBeVisible();

  await page.getByRole("button", { name: "Replace key" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove workspace key" }).click();

  const confirm = page.getByRole("dialog", { name: "Remove the workspace key?" });
  await expect(confirm).toContainText("fall back to the server's OPENAI_API_KEY");
  await confirm.getByRole("button", { name: "Remove key" }).click();

  await expect(page.getByText("Workspace key removed.", { exact: false })).toBeVisible();
  await expect(page.getByText("Server key")).toBeVisible();
  expect(deleted).toEqual(["AI_API_KEY", "OPENAI_API_KEY"]);
});
