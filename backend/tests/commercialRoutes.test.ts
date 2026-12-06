import { beforeAll, describe, expect, it } from "bun:test";
import { apiJson, getTestServer, login, markEmailVerified, ORIGIN, request } from "./helpers";
import { prismaUnscoped } from "../src/lib/prisma";

const run = Date.now().toString(36);
const foreignOwner = `quote.tenant.${run}@example.test`;

type Session = Awaited<ReturnType<typeof login>>;

async function signupWorkspace(name: string, email: string, workspace: string): Promise<Session> {
  const { url } = await getTestServer();
  const signup = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password: "tenant-pass-123" }),
  });
  expect(signup.status).toBe(200);
  const cookie = signup.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  await markEmailVerified(email);
  const created = await fetch(`${url}/api/workspaces`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      Cookie: cookie,
      "X-Moonlight-CSRF": "1",
    },
    body: JSON.stringify({ name: workspace }),
  });
  expect(created.status).toBe(201);
  const me = (await (await fetch(`${url}/api/me`, { headers: { Cookie: cookie } })).json()) as {
    user: { id: string; role: string; name: string };
  };
  return { cookie, userId: me.user.id, role: me.user.role, name: me.user.name };
}

beforeAll(async () => {
  await getTestServer();
});

describe("commercial document routes", () => {
  it("creates, reads, updates and deletes quotes and invoices per workspace", async () => {
    expect((await request(null, "/api/quotes")).status).toBe(401);

    const owner = await login("dana.whitfield@brightwavesolar.example");
    const foreign = await signupWorkspace("Foreign Quote Owner", foreignOwner, `Foreign Quotes ${run}`);
    const foreignWorkspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: foreign.userId } } },
    });
    await prismaUnscoped.workspacePlan.upsert({
      where: { workspaceId: foreignWorkspace.id },
      create: {
        workspaceId: foreignWorkspace.id,
        planId: "growth",
        status: "active",
        source: "manual",
        notes: "Commercial route isolation test",
      },
      update: { planId: "growth", status: "active" },
    });
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: owner.userId } } },
    });
    const deal = await prismaUnscoped.deal.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;

    const quote = await apiJson<{
      record: { id: string; totalMinor: number; subtotalMinor: number; lines: { totalMinor: number }[] };
    }>(owner, "/api/quotes", {
      method: "POST",
      json: {
        dealId: deal.id,
        number: `Q-ROUTE-${suffix}`,
        currency: "GBP",
        notes: "Route quote",
        lines: [
          {
            description: "Installation",
            quantityMilli: 1_000,
            unitPriceMinor: 10_000,
            taxRateBasisPoints: 2_000,
          },
        ],
      },
    });
    expect(quote.record.subtotalMinor).toBe(10_000);
    expect(quote.record.totalMinor).toBe(12_000);

    const quoteList = await apiJson<{ rows: { id: string }[] }>(owner, "/api/quotes");
    expect(quoteList.rows.some((row) => row.id === quote.record.id)).toBe(true);
    const quoteRead = await apiJson<{ record: { id: string; dealId: string } }>(
      owner,
      `/api/quotes/${quote.record.id}`,
    );
    expect(quoteRead.record.dealId).toBe(deal.id);

    expect((await request(foreign, `/api/quotes/${quote.record.id}`)).status).toBe(404);
    expect((await request(foreign, `/api/quotes/${quote.record.id}`, { method: "PATCH", json: { status: "accepted" } })).status).toBe(404);
    expect((await request(foreign, `/api/quotes/${quote.record.id}`, { method: "DELETE" })).status).toBe(404);
    const foreignList = await apiJson<{ rows: { id: string }[] }>(foreign, "/api/quotes");
    expect(foreignList.rows.some((row) => row.id === quote.record.id)).toBe(false);
    expect(
      (
        await request(foreign, "/api/quotes", {
          method: "POST",
          json: { dealId: deal.id, number: `Q-FOREIGN-${suffix}`, currency: "GBP", lines: [] },
        })
      ).status,
    ).toBe(400);

    const updatedQuote = await apiJson<{
      record: { status: string; subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number };
    }>(owner, `/api/quotes/${quote.record.id}`, {
      method: "PATCH",
      json: {
        status: "sent",
        validUntil: "2027-01-31T00:00:00.000Z",
        lines: [
          {
            description: "Installation",
            quantityMilli: 3_000,
            unitPriceMinor: 1_000,
            discountBasisPoints: 1_000,
            taxRateBasisPoints: 2_000,
          },
        ],
      },
    });
    expect(updatedQuote.record.status).toBe("sent");
    expect(updatedQuote.record.subtotalMinor).toBe(3_000);
    expect(updatedQuote.record.discountMinor).toBe(300);
    expect(updatedQuote.record.taxMinor).toBe(540);
    expect(updatedQuote.record.totalMinor).toBe(3_240);

    const creditQuote = await apiJson<{ record: { id: string; totalMinor: number } }>(owner, "/api/quotes", {
      method: "POST",
      json: {
        number: `Q-CREDIT-${suffix}`,
        currency: "GBP",
        lines: [{ description: "Service credit", quantityMilli: 1_000, unitPriceMinor: -1_500 }],
      },
    });
    expect(creditQuote.record.totalMinor).toBe(-1_500);
    expect((await request(owner, `/api/quotes/${creditQuote.record.id}`, { method: "DELETE" })).status).toBe(200);

    const invoice = await apiJson<{
      record: { id: string; quoteId: string; totalMinor: number; amountPaidMinor: number };
    }>(owner, "/api/invoices", {
      method: "POST",
      json: {
        quoteId: quote.record.id,
        number: `INV-ROUTE-${suffix}`,
        currency: "GBP",
        amountPaidMinor: 1_000,
        dueAt: "2027-02-28T00:00:00.000Z",
        lines: [
          {
            description: "Installation",
            quantityMilli: 2_000,
            unitPriceMinor: 1_200,
            taxRateBasisPoints: 2_000,
          },
        ],
      },
    });
    expect(invoice.record.quoteId).toBe(quote.record.id);
    expect(invoice.record.totalMinor).toBe(2_880);
    expect(invoice.record.amountPaidMinor).toBe(1_000);

    expect((await request(foreign, `/api/invoices/${invoice.record.id}`)).status).toBe(404);
    expect((await request(foreign, `/api/invoices/${invoice.record.id}`, { method: "PATCH", json: { status: "paid" } })).status).toBe(404);
    expect((await request(foreign, `/api/invoices/${invoice.record.id}`, { method: "DELETE" })).status).toBe(404);
    const foreignInvoices = await apiJson<{ rows: { id: string }[] }>(foreign, "/api/invoices");
    expect(foreignInvoices.rows.some((row) => row.id === invoice.record.id)).toBe(false);
    expect(
      (
        await request(foreign, "/api/invoices", {
          method: "POST",
          json: { quoteId: quote.record.id, number: `INV-FOREIGN-${suffix}`, currency: "GBP", lines: [] },
        })
      ).status,
    ).toBe(400);

    const paid = await apiJson<{ record: { status: string; amountPaidMinor: number; paidAt: string | null } }>(
      owner,
      `/api/invoices/${invoice.record.id}`,
      { method: "PATCH", json: { status: "paid", amountPaidMinor: 2_880 } },
    );
    expect(paid.record.status).toBe("paid");
    expect(paid.record.amountPaidMinor).toBe(2_880);
    expect(paid.record.paidAt).not.toBeNull();
    expect(
      (
        await request(owner, `/api/invoices/${invoice.record.id}`, {
          method: "PATCH",
          json: { amountPaidMinor: 2_881 },
        })
      ).status,
    ).toBe(400);

    expect((await request(owner, `/api/invoices/${invoice.record.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await request(owner, `/api/invoices/${invoice.record.id}`)).status).toBe(404);
    expect((await request(owner, `/api/quotes/${quote.record.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await request(owner, `/api/quotes/${quote.record.id}`)).status).toBe(404);
  });
});
