import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, ORIGIN, request, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const unique = Date.now().toString(36);
const adminEmail = `preferences.admin.${unique}@brightwavesolar.example`;
const adminPassword = "preferences-pass-123";
const LOGO = "data:image/png;base64,iVBORw0KGgo=";
const DEFAULTS = {
  currency: "USD",
  timezone: "America/Los_Angeles",
  dateFormat: "MMM d, yyyy",
  timeFormat: "12h",
  weekStartsOn: 0,
  currencyDecimals: 0,
  thousandsSeparator: ",",
  decimalSeparator: ".",
  currencyPosition: "before",
  fiscalYearStartMonth: 1,
  brandColor: "#FF7A59",
  logoDataUrl: null,
  notifyDealAssigned: true,
  notifyTaskDue: true,
  notifyInbox: true,
};

let superAdmin: Session;
let admin: Session;

async function signup(name: string, email: string, password: string) {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password }),
  });
  expect(response.status).toBe(200);
  return login(email, password);
}

beforeAll(async () => {
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  await prismaUnscoped.workspace.update({ where: { id: user.workspaceId! }, data: DEFAULTS });
  await apiJson(superAdmin, "/api/workspaces/invites", {
    method: "POST",
    json: { email: adminEmail, role: "admin" },
  });
  admin = await signup("Preferences Admin", adminEmail, adminPassword);
  const invites = await apiJson<{ invites: { email: string; token: string }[] }>(superAdmin, "/api/workspaces/invites");
  const invite = invites.invites.find((item) => item.email === adminEmail);
  if (!invite) throw new Error("preferences admin invitation was not created");
  await apiJson(admin, "/api/workspaces/accept", { method: "POST", json: { token: invite.token } });
});

afterAll(async () => {
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  await prismaUnscoped.workspace.update({ where: { id: user.workspaceId! }, data: DEFAULTS });
  await request(superAdmin, `/api/settings/users/${admin.userId}`, { method: "DELETE" }).catch(() => undefined);
});

describe("workspace preferences", () => {
  it("returns stable defaults and exposes them through /me", async () => {
    const settings = await apiJson<{
      workspace: {
        currency: string;
        timezone: string;
        dateFormat: string;
        timeFormat: string;
        weekStartsOn: number;
        currencyDecimals: number;
        thousandsSeparator: string;
        decimalSeparator: string;
        currencyPosition: string;
        fiscalYearStartMonth: number;
        brandColor: string;
        logoDataUrl: string | null;
        notifyDealAssigned: boolean;
        notifyTaskDue: boolean;
        notifyInbox: boolean;
      };
    }>(superAdmin, "/api/settings");
    expect(settings.workspace.currency).toBe("USD");
    expect(settings.workspace.timezone).toBe("America/Los_Angeles");
    expect(settings.workspace.dateFormat).toBe("MMM d, yyyy");
    expect(settings.workspace.timeFormat).toBe("12h");
    expect(settings.workspace.weekStartsOn).toBe(0);
    expect(settings.workspace.currencyDecimals).toBe(0);
    expect(settings.workspace.thousandsSeparator).toBe(",");
    expect(settings.workspace.decimalSeparator).toBe(".");
    expect(settings.workspace.currencyPosition).toBe("before");
    expect(settings.workspace.fiscalYearStartMonth).toBe(1);
    expect(settings.workspace.brandColor).toBe("#FF7A59");
    expect(settings.workspace.logoDataUrl).toBeNull();
    expect(settings.workspace.notifyDealAssigned).toBe(true);
    expect(settings.workspace.notifyTaskDue).toBe(true);
    expect(settings.workspace.notifyInbox).toBe(true);

    const me = await apiJson<{ user: { workspace: { currency: string } } }>(superAdmin, "/api/me");
    expect(me.user.workspace.currency).toBe("USD");
  });

  it("lets a Super Admin update every workspace preference", async () => {
    const updated = await apiJson<{ workspace: { currency: string; timezone: string; dateFormat: string; timeFormat: string; weekStartsOn: number; currencyDecimals: number; thousandsSeparator: string; decimalSeparator: string; currencyPosition: string; fiscalYearStartMonth: number; brandColor: string; logoDataUrl: string; notifyDealAssigned: boolean; notifyTaskDue: boolean; notifyInbox: boolean } }>(
      superAdmin,
      "/api/settings/workspace",
      {
        method: "PATCH",
        json: {
          currency: "EUR",
          timezone: "Europe/Berlin",
          dateFormat: "dd/MM/yyyy",
          timeFormat: "24h",
          weekStartsOn: 1,
          currencyDecimals: 2,
          thousandsSeparator: ".",
          decimalSeparator: ",",
          currencyPosition: "after",
          fiscalYearStartMonth: 4,
          brandColor: "#123abc",
          logoDataUrl: LOGO,
          notifyDealAssigned: false,
          notifyTaskDue: false,
          notifyInbox: false,
        },
      },
    );
    expect(updated.workspace).toMatchObject({
      currency: "EUR",
      timezone: "Europe/Berlin",
      dateFormat: "dd/MM/yyyy",
      timeFormat: "24h",
      weekStartsOn: 1,
      currencyDecimals: 2,
      thousandsSeparator: ".",
      decimalSeparator: ",",
      currencyPosition: "after",
      fiscalYearStartMonth: 4,
      brandColor: "#123ABC",
      logoDataUrl: LOGO,
      notifyDealAssigned: false,
      notifyTaskDue: false,
      notifyInbox: false,
    });

    const audit = await apiJson<{
      rows: { action: string; metadata: { after?: { currency?: string; timezone?: string } } | null }[];
    }>(superAdmin, "/api/settings/audit?action=workspace.updated&pageSize=25");
    const entry = audit.rows.find((row) => row.metadata?.after?.currency === "EUR");
    expect(entry).toBeTruthy();
    expect(entry?.metadata?.after?.timezone).toBe("Europe/Berlin");
  });

  it("blocks admins from changing currency but permits other preferences", async () => {
    const blocked = await request(admin, "/api/settings/workspace", {
      method: "PATCH",
      json: { currency: "GBP" },
    });
    expect(blocked.status).toBe(403);

    const updated = await apiJson<{ workspace: { timezone: string; currency: string } }>(
      admin,
      "/api/settings/workspace",
      // A full settings form may include the unchanged currency; that is not a currency change.
      { method: "PATCH", json: { currency: "EUR", timezone: "America/New_York" } },
    );
    expect(updated.workspace.timezone).toBe("America/New_York");
    expect(updated.workspace.currency).toBe("EUR");
  });

  it("rejects invalid preference values", async () => {
    const cases = [
      { currency: "BTC" },
      { timezone: "Mars/Olympus" },
      { dateFormat: "YYYY/DD/MM" },
      { timeFormat: "36h" },
      { weekStartsOn: 2 },
      { currencyDecimals: 4 },
      { thousandsSeparator: ".", decimalSeparator: "." },
      { currencyPosition: "middle" },
      { fiscalYearStartMonth: 13 },
      { brandColor: "orange" },
      { logoDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
      { notifyInbox: "yes" },
    ];
    for (const json of cases) {
      const response = await request(superAdmin, "/api/settings/workspace", { method: "PATCH", json });
      expect(response.status).toBe(400);
    }
  });

  it("rejects oversized logos and missing settings", async () => {
    const oversized = await request(superAdmin, "/api/settings/workspace", {
      method: "PATCH",
      json: { logoDataUrl: `data:image/png;base64,${"A".repeat(200001)}` },
    });
    expect(oversized.status).toBe(400);

    const empty = await request(superAdmin, "/api/settings/workspace", { method: "PATCH", json: {} });
    expect(empty.status).toBe(400);
  });
});
