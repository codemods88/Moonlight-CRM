import { describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer, login, markEmailVerified, ORIGIN, type Session } from "./helpers";

const unique = Date.now().toString(36);
const email = `localisation.${unique}@example.com`;
const password = "localisation-pass-123";
let session: Session | null = null;

async function signup(name: string, address: string, secret: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email: address, password: secret }),
  });
  expect(response.status).toBe(200);
  await markEmailVerified(address);
  return login(address, secret);
}

describe("UK-first workspace defaults", () => {
  it("creates a new workspace with GBP, London and two decimal places", async () => {
    session = await signup("Localisation Owner", email, password);
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        Cookie: session.cookie,
        "X-Moonlight-CSRF": "1",
      },
      body: JSON.stringify({ name: `Localisation ${unique}` }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      workspace: {
        id: string;
        currency: string;
        timezone: string;
        currencyDecimals: number;
        dateFormat: string;
        timeFormat: string;
        weekStartsOn: number;
        fiscalYearStartMonth: number;
      };
    };
    expect(body.workspace.currency).toBe("GBP");
    expect(body.workspace.timezone).toBe("Europe/London");
    expect(body.workspace.currencyDecimals).toBe(2);
    expect(body.workspace.dateFormat).toBe("dd/MM/yyyy");
    expect(body.workspace.timeFormat).toBe("24h");
    expect(body.workspace.weekStartsOn).toBe(1);
    expect(body.workspace.fiscalYearStartMonth).toBe(4);
  });

  it("leaves an existing workspace's settings unchanged", async () => {
    // The seeded fixture is a US workspace and must not be rewritten by the
    // UK-first creation defaults.
    const seeded = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { email: "dana.whitfield@brightwavesolar.example" } } },
      select: { currency: true, timezone: true, currencyDecimals: true },
    });
    expect(seeded.currency).toBe("USD");
    expect(seeded.timezone).toBe("America/Los_Angeles");
    expect(seeded.currencyDecimals).toBe(0);
  });
});
