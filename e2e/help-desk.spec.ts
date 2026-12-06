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

test("Help Desk summary shows the exact total and its pager", async ({ page }) => {
  await openHelpDesk(page);

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  await expect(page.locator(".index-card .card-header")).toContainText(
    `${total.toLocaleString("en-US")} total ticket`,
  );

  const nextPage = page.getByRole("button", { name: "Next page" });
  if (total > 25) {
    await expect(page.getByText(`1–25 of ${total.toLocaleString("en-US")}`)).toBeVisible();
    await expect(nextPage).toBeEnabled();
  } else {
    await expect(nextPage).toHaveCount(0);
  }
});

test("Help Desk All open pages through the exact filtered total", async ({ page }) => {
  await openHelpDesk(page);

  const allOpenTab = page.getByRole("tab", { name: /^All open/ });
  const [firstResponse] = await Promise.all([
    page.waitForResponse((candidate) => {
      if (new URL(candidate.url()).pathname !== "/api/tickets") return false;
      const params = new URL(candidate.url()).searchParams;
      return (
        params.get("page") === "1" &&
        params.get("pageSize") === "25" &&
        ticketFilters(candidate.url())?.some(
          (filter) => filter.field === "status" && filter.op === "neq" && filter.value === "Closed",
        ) === true
      );
    }),
    allOpenTab.click(),
  ]);
  const first = (await firstResponse.json()) as {
    rows: { id: string }[];
    total: number;
    pageSize: number;
  };
  expect(first.pageSize).toBe(25);
  expect(first.total).toBeGreaterThan(first.pageSize);
  expect(first.rows).toHaveLength(first.pageSize);
  await expect(
    page.getByText(`1–25 of ${first.total.toLocaleString("en-US")}`),
  ).toBeVisible();

  const [secondResponse] = await Promise.all([
    page.waitForResponse((candidate) => {
      if (new URL(candidate.url()).pathname !== "/api/tickets") return false;
      const params = new URL(candidate.url()).searchParams;
      return (
        params.get("page") === "2" &&
        params.get("pageSize") === "25" &&
        ticketFilters(candidate.url())?.some(
          (filter) => filter.field === "status" && filter.op === "neq" && filter.value === "Closed",
        ) === true
      );
    }),
    page.getByRole("button", { name: "Next page" }).click(),
  ]);
  const second = (await secondResponse.json()) as { rows: { id: string }[] };
  expect(second.rows).toHaveLength(Math.min(first.pageSize, first.total - first.pageSize));
  expect(second.rows[0].id).not.toBe(first.rows[0].id);
  await expect(
    page.getByText(`26–${first.total.toLocaleString("en-US")} of ${first.total.toLocaleString("en-US")}`),
  ).toBeVisible();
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
    pageSize: number;
  };

  await expect(page.getByRole("tab", { name: /^High priority/, selected: true })).toBeVisible();
  expect(body.pageSize).toBe(25);
  expect(body.rows).toHaveLength(Math.min(body.pageSize, body.total));
  await expect(page.locator(".index-card .card-header")).toContainText(
    `${body.total.toLocaleString("en-US")} total ticket`,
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
