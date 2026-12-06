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

async function openHelpDesk(page: Page) {
  await login(page);
  await page.goto("/help-desk");
  await expect(page.getByRole("heading", { name: /Help Desk/ })).toBeVisible();
  await expect(page.getByText(/^\d+ tickets$/)).toBeVisible();
}

function ticketFilters(responseUrl: string): { field: string; op: string; value: string }[] | null {
  const raw = new URL(responseUrl).searchParams.get("filters");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as { field: string; op: string; value: string }[]) : null;
  } catch {
    return null;
  }
}

test("Help Desk Unassigned shows its zero-state without a failing ticket request", async ({ page }) => {
  const failures: string[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/tickets" && response.status() >= 400) {
      failures.push(`${response.status()} ${response.url()}`);
    }
  });

  await openHelpDesk(page);

  const unassignedTab = page.getByRole("tab", { name: /^Unassigned/ });
  await unassignedTab.click();

  await expect(unassignedTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".index-card")).toContainText("No unassigned tickets");
  await expect(page.locator(".index-card")).toContainText(
    "Every ticket in this portal currently has an owner.",
  );
  await expect(page.getByRole("button", { name: "View open tickets" })).toBeVisible();
  await expect(page.locator("table.data-table tbody tr")).toHaveCount(0);
  expect(failures).toEqual([]);
});

test("Help Desk High priority KPI opens the correct open, high-priority filter", async ({ page }) => {
  await openHelpDesk(page);

  const kpi = page.getByRole("button", { name: /High priority open/ });
  await expect(kpi).toBeVisible();
  const kpiCount = Number((await kpi.locator(".kpi-value").innerText()).trim());

  const [response] = await Promise.all([
    page.waitForResponse((candidate) => {
      if (new URL(candidate.url()).pathname !== "/api/tickets") return false;
      const filters = ticketFilters(candidate.url());
      return (
        filters?.some(
          (filter) => filter.field === "priority" && filter.op === "eq" && filter.value === "High",
        ) === true &&
        filters.some(
          (filter) => filter.field === "status" && filter.op === "neq" && filter.value === "Closed",
        )
      );
    }),
    kpi.click(),
  ]);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    rows: { priority: string; status: string }[];
    total: number;
  };

  await expect(page.getByRole("tab", { name: /^High priority/, selected: true })).toBeVisible();
  await expect(page.locator(".index-card .card-header")).toContainText(
    `${body.rows.length} record`,
  );
  expect(body.total).toBe(kpiCount);
  expect(body.rows.every((ticket) => ticket.priority === "High")).toBe(true);
  expect(body.rows.every((ticket) => ticket.status !== "Closed")).toBe(true);

  if (body.rows.length) {
    const visibleRows = page.locator("table.data-table tbody tr");
    await expect(visibleRows).toHaveCount(body.rows.length);
    const priorities = await visibleRows.locator("td:nth-child(3)").allInnerTexts();
    expect(priorities.map((priority) => priority.trim())).toEqual(
      body.rows.map(() => "High"),
    );
  } else {
    await expect(page.locator(".index-card")).toContainText("No high-priority open tickets");
  }
});
