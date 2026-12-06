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

test("Help Desk pager supports first, last and jump navigation", async ({ page }) => {
  await openHelpDesk(page);

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  const pages = Math.max(1, Math.ceil(total / 25));
  expect(pages).toBeGreaterThan(1);

  const first = page.getByRole("button", { name: "First page" });
  const last = page.getByRole("button", { name: "Last page" });
  await expect(page.getByText(`Page 1 of ${pages}`)).toBeVisible();
  await expect(first).toBeDisabled();

  await last.click();
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]page=${pages}(?:&|$)`));
  await expect(last).toBeDisabled();

  await first.click();
  await expect(page.getByText(`Page 1 of ${pages}`)).toBeVisible();
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(first).toBeDisabled();

  await page.getByLabel("Jump to page").fill(String(pages));
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]page=${pages}(?:&|$)`));

  await page.getByLabel("Jump to page").fill("999");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]page=${pages}(?:&|$)`));
});

test("Help Desk supports 50 and 100 row page sizes and the last page", async ({ page }) => {
  await login(page);
  await page.goto("/help-desk?tab=summary&sort=createDate&dir=desc&page=1&pageSize=50");

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  await expect(totalBadge).toBeVisible();
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  const pages = Math.max(1, Math.ceil(total / 50));
  expect(pages).toBeGreaterThan(1);

  await expect(page.getByText(`Page 1 of ${pages}`)).toBeVisible();
  await expect(page.getByText(`1–50 of ${total.toLocaleString("en-US")}`)).toBeVisible();
  await expect(page.locator("table.data-table tbody tr")).toHaveCount(50);

  await page.getByRole("button", { name: "Last page" }).click();
  await expect(page).toHaveURL(/[?&]page=2(?:&|$)/);
  await expect(page.getByText(`Page ${pages} of ${pages}`)).toBeVisible();
  await expect(
    page.getByText(`51–${total.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`),
  ).toBeVisible();
  await expect(page.locator("table.data-table tbody tr")).toHaveCount(total - 50);
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Last page" })).toBeDisabled();

  await page.getByLabel("Records per page").selectOption("100");
  await expect(page).toHaveURL(/pageSize=100/);
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(page.locator("table.data-table tbody tr")).toHaveCount(total);
  await expect(page.getByRole("navigation", { name: "Pagination" })).toHaveCount(0);
});

test("Help Desk clamps an out-of-range page to the last page", async ({ page }) => {
  await login(page);
  await page.goto("/help-desk?tab=summary&sort=createDate&dir=desc&page=999&pageSize=50");

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  await expect(totalBadge).toBeVisible();
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  const lastPage = Math.max(1, Math.ceil(total / 50));

  await expect(page.getByText(`Page ${lastPage} of ${lastPage}`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]page=${lastPage}(?:&|$)`));
  await expect(
    page.getByText(
      `${((lastPage - 1) * 50 + 1).toLocaleString("en-US")}–${total.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`,
    ),
  ).toBeVisible();
});

test("Help Desk resets paging on tab, sort and page-size changes", async ({ page }) => {
  await login(page);
  await page.goto("/help-desk?tab=summary&sort=createDate&dir=desc&page=2&pageSize=25");

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  await expect(totalBadge).toBeVisible();
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  const pages = Math.max(1, Math.ceil(total / 25));
  await expect(page.getByText(`Page 2 of ${pages}`)).toBeVisible();

  await page.getByRole("tab", { name: /^All open/ }).click();
  await expect(page).toHaveURL(/tab=allOpen/);
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(page.getByRole("tab", { name: /^All open/, selected: true })).toBeVisible();
  await expect(page.getByText(/^1–25 of /)).toBeVisible();

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/[?&]page=2(?:&|$)/);
  await expect(page.getByText(/^26–/)).toBeVisible();

  await page.getByRole("button", { name: "Sort by Priority" }).click();
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(page).toHaveURL(/sort=priority/);
  await expect(page).toHaveURL(/dir=asc/);

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/[?&]page=2(?:&|$)/);
  await page.getByLabel("Records per page").selectOption("50");
  await expect(page).toHaveURL(/[?&]page=1(?:&|$)/);
  await expect(page).toHaveURL(/pageSize=50/);
});

test("Help Desk exposes accessible sorting, table navigation and pager state", async ({ page }) => {
  await openHelpDesk(page);

  const table = page.getByRole("table", { name: /Summary table/ });
  await expect(table).toBeVisible();
  const pager = page.getByRole("navigation", { name: "Pagination" });
  await expect(pager).toBeVisible();
  await expect(pager.getByRole("button", { name: "Page 1" })).toHaveAttribute("aria-current", "page");

  const priorityHeader = page.getByRole("columnheader", { name: /Priority/ });
  await expect(priorityHeader).toHaveAttribute("aria-sort", "none");
  const prioritySort = page.getByRole("button", { name: "Sort by Priority" });
  await prioritySort.focus();
  await page.keyboard.press("Enter");
  await expect(priorityHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(page).toHaveURL(/sort=priority/);
  await expect(page).toHaveURL(/dir=asc/);

  await prioritySort.focus();
  await page.keyboard.press(" ");
  await expect(priorityHeader).toHaveAttribute("aria-sort", "descending");
  await expect(page).toHaveURL(/dir=desc/);

  const firstRow = page.locator("tbody tr").first();
  await firstRow.focus();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/tickets\/[^/]+$/);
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

test("Help Desk restores tab, sort and paging from the URL across refresh and history", async ({ page }) => {
  await login(page);
  await page.goto("/help-desk?tab=allOpen&sort=priority&dir=asc&page=1&pageSize=25");

  await expect(page.getByRole("tab", { name: /^All open/, selected: true })).toBeVisible();
  await expect(page.locator(".index-card .card-header")).toContainText("sorted by priority ascending");
  await expect(page.getByText(/^1–25 of /)).toBeVisible();
  await expect(page).toHaveURL(/tab=allOpen/);
  await expect(page).toHaveURL(/sort=priority/);
  await expect(page).toHaveURL(/dir=asc/);
  await expect(page).toHaveURL(/page=1/);
  await expect(page).toHaveURL(/pageSize=25/);

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText(/^26–/)).toBeVisible();

  await page.reload();
  await expect(page.getByRole("tab", { name: /^All open/, selected: true })).toBeVisible();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator(".index-card .card-header")).toContainText("sorted by priority ascending");
  await expect(page.getByText(/^26–/)).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/page=1/);
  await expect(page.getByRole("tab", { name: /^All open/, selected: true })).toBeVisible();
  await expect(page.getByText(/^1–25 of /)).toBeVisible();
});

test("Help Desk rejects invalid URL view values and clamps an oversized page", async ({ page }) => {
  await login(page);
  await page.goto("/help-desk?tab=nope&sort=nope&dir=nope&page=9999&pageSize=999");

  const totalBadge = page.locator(".page-header .badge").filter({ hasText: /^\d+ tickets$/ });
  await expect(totalBadge).toBeVisible();
  const total = Number((await totalBadge.innerText()).replace(/[^\d]/g, ""));
  const lastPage = Math.max(1, Math.ceil(total / 25));

  await expect(page.getByRole("tab", { name: /^Summary/, selected: true })).toBeVisible();
  await expect(page.locator(".index-card .card-header")).toContainText("sorted by createDate descending");
  await expect(page).toHaveURL(/tab=summary/);
  await expect(page).toHaveURL(/sort=createDate/);
  await expect(page).toHaveURL(/dir=desc/);
  await expect(page).toHaveURL(/pageSize=25/);
  await expect(page).toHaveURL(new RegExp(`[?&]page=${lastPage}(?:&|$)`));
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
