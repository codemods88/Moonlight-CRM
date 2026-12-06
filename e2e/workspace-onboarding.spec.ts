import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "BrowserPass123!";

type BrowserProblems = { errors: string[] };

function watch(page: Page, label: string, problems: BrowserProblems) {
  page.on("pageerror", (error) => problems.errors.push(`${label}: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 500) problems.errors.push(`${label}: ${response.status()} ${response.url()}`);
  });
}

async function fillSignup(
  page: Page,
  input: { name: string; email: string; workspace?: string },
) {
  await page.getByLabel("Full name").fill(input.name);
  if (input.workspace) await page.getByLabel("Company or workspace name").fill(input.workspace);
  const email = page.getByLabel("Email address");
  if ((await email.inputValue()) !== input.email) await email.fill(input.email);
  const passwords = page.locator('.login-card input[autocomplete="new-password"]');
  await passwords.nth(0).fill(PASSWORD);
  await passwords.nth(1).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

test.describe("workspace onboarding and team access", () => {
  test.setTimeout(120_000);

  test("invites, team scoping and read-only member settings work end to end", async ({ browser }) => {
    const problems: BrowserProblems = { errors: [] };
    const adminContext = await browser.newContext();
    const admin = await adminContext.newPage();
    watch(admin, "admin", problems);

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const workspace = `Verification Co ${stamp}`;
    const teamName = `Support ${stamp}`;
    const renamedTeam = `Success ${stamp}`;
    const adminEmail = `ui.admin.${stamp}@example.com`;
    const memberEmail = `ui.member.${stamp}@example.com`;
    const memberName = "UI Member";
    let inviteToken = "";

    const memberContext = await browser.newContext();
    const member = await memberContext.newPage();
    watch(member, "member", problems);

    try {
      await admin.goto("/signup");
      await fillSignup(admin, { name: "UI Admin", email: adminEmail, workspace });
      await admin.waitForURL(/\/onboarding(?:\?|$)/, { timeout: 15_000 });
      await expect(admin.getByLabel("Company or workspace name")).toHaveValue(workspace);
      await admin.getByRole("button", { name: "Create workspace" }).click();
      await admin.waitForURL(/\/contacts$/, { timeout: 15_000 });
      const adminMe = await admin.evaluate(async () => (await (await fetch("/api/me")).json()) as {
        user: { role: string; workspace: { name: string } | null };
      });
      expect(adminMe.user.role).toBe("super_admin");
      expect(adminMe.user.workspace?.name).toBe(workspace);

      await admin.goto("/settings");
      await expect(admin.getByRole("heading", { name: "Users & Teams" })).toBeVisible();
      for (const [button, expected] of [
        ["Teams", "Teams"],
        ["Deal pipelines", "Deal pipelines"],
        ["Workspace & access", "Invite teammates"],
        ["Custom fields", "Contact custom fields"],
        ["Email outbox", "Email outbox"],
        ["Trash", "Trash"],
      ]) {
        await admin.getByRole("button", { name: button, exact: true }).click();
        await expect(admin.getByText(expected, { exact: true }).first()).toBeVisible();
      }

      await admin.getByRole("button", { name: "Workspace & access", exact: true }).click();
      await admin.getByLabel("Invite email address").fill(memberEmail);
      const [inviteResponse] = await Promise.all([
        admin.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/workspaces/invites" &&
            response.request().method() === "POST",
        ),
        admin.getByRole("button", { name: "Create invite" }).click(),
      ]);
      expect(inviteResponse.status()).toBe(201);
      const inviteBody = (await inviteResponse.json()) as {
        invite: { email: string };
        token: string;
      };
      expect(inviteBody.invite.email).toBe(memberEmail);
      inviteToken = inviteBody.token;
      expect(inviteToken.length).toBeGreaterThan(10);
      await expect(admin.getByRole("dialog").getByText(memberEmail, { exact: true })).toBeVisible();

      const adminContactStatus = await admin.evaluate(async (email) => {
        const response = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
          body: JSON.stringify({ firstName: "Admin", lastName: "Owned", email }),
        });
        return response.status;
      }, `admin.owned.${stamp}@example.com`);
      expect(adminContactStatus).toBe(201);

      await member.goto(`/signup?invite=${encodeURIComponent(inviteToken)}`);
      await expect(member.getByText(/You are joining/)).toBeVisible();
      await fillSignup(member, { name: memberName, email: memberEmail });
      await member.waitForURL(/\/onboarding(?:\?|$)/, { timeout: 15_000 });
      await member.getByRole("button", { name: "Join workspace" }).click();
      await member.waitForURL(/\/contacts$/, { timeout: 15_000 });
      const memberMe = await member.evaluate(async () => (await (await fetch("/api/me")).json()) as {
        user: { role: string; workspace: { name: string } | null };
      });
      expect(memberMe.user.role).toBe("member");
      expect(memberMe.user.workspace?.name).toBe(workspace);

      const memberContactStatus = await member.evaluate(async (email) => {
        const response = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Moonlight-CSRF": "1" },
          body: JSON.stringify({ firstName: "Member", lastName: "Owned", email }),
        });
        return response.status;
      }, `member.owned.${stamp}@example.com`);
      expect(memberContactStatus).toBe(201);

      await admin.goto("/settings");
      await admin.getByRole("button", { name: "Teams", exact: true }).click();
      await admin.getByLabel("New team name").fill(teamName);
      await admin.getByLabel("New team description").fill("Browser verification team");
      await admin.getByRole("button", { name: "Create team" }).click();
      await expect(admin.getByText(teamName, { exact: true }).first()).toBeVisible();

      await admin.getByRole("button", { name: "Users & Teams", exact: true }).click();
      await admin.getByLabel(`Team for ${memberName}`).selectOption({ label: teamName });
      await expect
        .poll(
          async () =>
            admin.evaluate(async (name) => {
              const settings = (await (await fetch("/api/settings")).json()) as {
                users: { name: string; team: { name: string } | null }[];
              };
              return settings.users.find((user) => user.name === name)?.team?.name ?? null;
            }, memberName),
          { timeout: 10_000 },
        )
        .toBe(teamName);

      await admin.getByRole("button", { name: "Teams", exact: true }).click();
      await expect(admin.getByText("1 member", { exact: true }).first()).toBeVisible();

      await admin.goto("/settings#workspace");
      await expect(admin.getByLabel("Invite email address")).toBeVisible();
      const scoping = admin.getByRole("checkbox").first();
      if (!(await scoping.isChecked())) await scoping.click();
      await expect(admin.getByText("Enabled", { exact: true })).toBeVisible();

      await member.goto("/contacts");
      await expect(member.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();
      await expect
        .poll(
          async () =>
            member.evaluate(async () => {
              const payload = (await (await fetch("/api/contacts")).json()) as {
                total: number;
                rows: { firstName: string }[];
              };
              return { total: payload.total, firstName: payload.rows[0]?.firstName ?? null };
            }),
          { timeout: 10_000 },
        )
        .toEqual({ total: 1, firstName: "Member" });

      const adminContactTotal = await admin.evaluate(async () => {
        const payload = (await (await fetch("/api/contacts")).json()) as { total: number };
        return payload.total;
      });
      expect(adminContactTotal).toBe(2);

      await member.goto("/settings#workspace");
      await expect(member.getByText("You do not have permission to invite teammates.")).toBeVisible();
      await member.getByRole("button", { name: "Users & Teams", exact: true }).click();
      await expect(
        member.getByText("You do not have permission to change roles, record scope or user access."),
      ).toBeVisible();

      await admin.goto("/settings#teams");
      await admin.getByRole("button", { name: `Edit ${teamName}`, exact: true }).click();
      await admin.getByLabel(`Team name for ${teamName}`).fill(renamedTeam);
      await admin.getByLabel(`Team description for ${teamName}`).fill("Renamed during browser verification");
      await admin.getByLabel(`Team lead for ${teamName}`).selectOption({ label: memberName });
      await admin.getByRole("button", { name: "Save team", exact: true }).click();
      await expect(admin.getByText(renamedTeam, { exact: true }).first()).toBeVisible();
      await expect(admin.getByText(`Lead: ${memberName}`, { exact: true })).toBeVisible();

      await admin.getByRole("button", { name: `Delete ${renamedTeam}`, exact: true }).click();
      await expect(admin.getByRole("dialog")).toContainText(renamedTeam);
      await admin.getByRole("button", { name: "Delete team", exact: true }).click();
      await expect(admin.getByText(renamedTeam, { exact: true })).toHaveCount(0);
      const memberTeam = await admin.evaluate(async (name) => {
        const settings = (await (await fetch("/api/settings")).json()) as {
          users: { name: string; team: { name: string } | null }[];
        };
        return settings.users.find((user) => user.name === name)?.team;
      }, memberName);
      expect(memberTeam).toBeNull();

      expect(problems.errors).toEqual([]);
    } finally {
      await adminContext.close();
      await memberContext.close();
    }
  });

  test("the onboarding screen creates a workspace after account signup", async ({ browser }) => {
    const problems: BrowserProblems = { errors: [] };
    const context = await browser.newContext();
    const page = await context.newPage();
    watch(page, "onboarding", problems);
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `ui.onboard.${stamp}@example.com`;
    const workspace = `Onboarding Co ${stamp}`;

    try {
      await page.goto("/signup");
      const status = await page.evaluate(async (accountEmail) => {
        const response = await fetch("/api/auth/sign-up/email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "UI Onboarder", email: accountEmail, password: "BrowserPass123!" }),
        });
        return response.status;
      }, email);
      expect(status).toBe(200);

      await page.goto("/onboarding");
      await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
      await page.getByLabel("Company or workspace name").fill(workspace);
      await page.getByRole("button", { name: "Create workspace" }).click();
      await page.waitForURL(/\/contacts$/, { timeout: 15_000 });
      const me = await page.evaluate(async () => (await (await fetch("/api/me")).json()) as {
        user: { workspace: { name: string } | null };
      });
      expect(me.user.workspace?.name).toBe(workspace);
      expect(problems.errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
