import { expect, test, type Page, type Route } from "@playwright/test";

const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const DEMO_PASSWORD = "hubspot-demo";

type SyncStatus = {
  linked: boolean;
  cloudUrl: string | null;
  online: boolean;
  lastSyncAt: string | null;
  pending: number;
  localRecords: number;
  adoptionPending: boolean;
  lastError: string | null;
};

const LOCAL_ONLY_STATUS: SyncStatus = {
  linked: false,
  cloudUrl: null,
  online: false,
  lastSyncAt: null,
  pending: 3,
  localRecords: 37,
  adoptionPending: false,
  lastError: null,
};

type LinkBody = { cloudUrl: string; token: string; adoptLocal: boolean };

async function mockDesktopBridge(
  page: Page,
  initialStatus: SyncStatus,
  onLink: (body: LinkBody, attempt: number) => { status: number; body: unknown },
): Promise<{ posts: LinkBody[] }> {
  let status = initialStatus;
  const posts: LinkBody[] = [];

  await page.addInitScript(() => {
    (window as Window & { desktop?: { isDesktop?: boolean } }).desktop = { isDesktop: true };
  });
  await page.route("**/api/desktop/sync/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/desktop/sync/status" && request.method() === "GET") {
      await route.fulfill({ json: status });
      return;
    }
    if (path === "/api/desktop/sync/link" && request.method() === "POST") {
      const body = request.postDataJSON() as LinkBody;
      posts.push(body);
      const result = onLink(body, posts.length);
      if (result.status === 200) {
        const next = result.body as SyncStatus;
        status = next;
      }
      await route.fulfill({ status: result.status, json: result.body });
      return;
    }
    await route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  return { posts };
}

async function openDesktopSettings(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(DEMO_EMAIL);
  await page.locator('.login-card input[type="password"]').fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
  await page.goto("/settings#desktop");
  await expect(page.getByRole("heading", { name: "Desktop data" })).toBeVisible();
}

async function openConnectForm(page: Page): Promise<void> {
  await page.getByLabel("Cloud URL").fill("https://crm.example.com");
  await page.getByLabel("Workspace API key").fill("mk_test_key");
  await page.getByRole("button", { name: "Connect desktop" }).click();
}

test("desktop panel presents an independent local-only workspace", async ({ page }) => {
  await mockDesktopBridge(page, LOCAL_ONLY_STATUS, () => {
    throw new Error("The local-only panel must not link on its own.");
  });
  await openDesktopSettings(page);

  await expect(page.getByText("This desktop is independent.", { exact: false })).toBeVisible();
  await expect(page.getByText("Local only", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("This computer only", { exact: true })).toBeVisible();
  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(page.locator(".desktop-sync-metric").filter({ hasText: "Local records" })).toContainText("37");
  await expect(page.getByText("Local-only mode.", { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect to cloud (optional)" })).toBeVisible();
  await expect(page.getByLabel("Cloud URL")).toBeVisible();
  await expect(page.getByLabel("Workspace API key")).toBeVisible();
});

test("connecting a populated desktop asks for confirmation and sends adoptLocal", async ({ page }) => {
  const bridge = await mockDesktopBridge(page, { ...LOCAL_ONLY_STATUS, localRecords: 4 }, (body, attempt) => {
    if (attempt === 1) {
      return {
        status: 409,
        body: {
          error: "This desktop has local records. Confirm that they should be uploaded before connecting.",
          code: "DESKTOP_LOCAL_DATA",
        },
      };
    }
    return {
      status: 200,
      body: {
        ...LOCAL_ONLY_STATUS,
        linked: true,
        online: true,
        cloudUrl: body.cloudUrl,
        lastSyncAt: "2026-12-07T12:00:00.000Z",
        pending: 0,
        localRecords: 4,
      } satisfies SyncStatus,
    };
  });
  await openDesktopSettings(page);
  await openConnectForm(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Upload this local workspace?");
  await expect(dialog).toContainText("4 local records");
  await expect(dialog).toContainText("The cloud workspace must be empty.");
  await expect(dialog).toContainText("Other local users are not created in the cloud");
  expect(bridge.posts).toHaveLength(1);
  expect(bridge.posts[0]).toMatchObject({
    cloudUrl: "https://crm.example.com",
    token: "mk_test_key",
    adoptLocal: false,
  });

  await page.getByRole("button", { name: "Upload and connect" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByText("This local workspace is now connected to the cloud and its records were uploaded.")).toBeVisible();
  expect(bridge.posts).toHaveLength(2);
  expect(bridge.posts[1]).toMatchObject({
    cloudUrl: "https://crm.example.com",
    token: "mk_test_key",
    adoptLocal: true,
  });
});

test("a failed upload explains that reconnecting resumes it", async ({ page }) => {
  const bridge = await mockDesktopBridge(
    page,
    { ...LOCAL_ONLY_STATUS, localRecords: 4, adoptionPending: true },
    (_body, attempt) =>
      attempt === 1
        ? {
            status: 409,
            body: {
              error: "This desktop has local records. Confirm that they should be uploaded before connecting.",
              code: "DESKTOP_LOCAL_DATA",
            },
          }
        : {
            status: 200,
            body: {
              ...LOCAL_ONLY_STATUS,
              linked: true,
              online: true,
              cloudUrl: "https://crm.example.com",
              lastSyncAt: "2026-12-07T12:00:00.000Z",
              pending: 0,
              localRecords: 4,
            } satisfies SyncStatus,
          },
  );
  await openDesktopSettings(page);

  await expect(page.getByText("A previous upload did not finish.", { exact: false })).toBeVisible();
  await openConnectForm(page);

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Upload this local workspace?");
  await expect(dialog).toContainText("A previous upload did not finish.");
  await expect(dialog).toContainText("Confirming resumes it and skips records the cloud already received.");

  await page.getByRole("button", { name: "Upload and connect" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  expect(bridge.posts.at(-1)).toMatchObject({ adoptLocal: true });
});
