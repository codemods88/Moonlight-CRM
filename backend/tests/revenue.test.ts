import { beforeAll, describe, expect, it } from "bun:test";
import {
  apiJson,
  getTestServer,
  login,
  markEmailVerified,
  ORIGIN,
  request,
  type Session,
} from "./helpers";
import { prismaUnscoped } from "../src/lib/prisma";
import { createCreditNote } from "../src/services/commercialDocuments";
import { setWorkspacePlan } from "../src/services/entitlements";

const run = Date.now().toString(36);
let admin: Session;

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
  admin = await login("dana.whitfield@brightwavesolar.example");
});

type QuoteRecord = {
  id: string;
  number: string;
  status: string;
  approvalStatus: string;
  publicToken: string | null;
  totalMinor: number;
  lines: { totalMinor: number }[];
  deal?: { id: string } | null;
};

type InvoiceRecord = {
  id: string;
  number: string;
  quoteId: string | null;
  publicToken: string | null;
  status: string;
  totalMinor: number;
  amountPaidMinor: number;
  paidAt: string | null;
  lines: { totalMinor: number }[];
};

describe("revenue quote-to-invoice flow", () => {
  it("requires the revenue module for catalog and document routes", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    await setWorkspacePlan({ workspaceId: workspace.id, planId: "core", assignedById: admin.userId });
    try {
      expect((await request(admin, "/api/products")).status).toBe(403);
      expect((await request(admin, "/api/quotes")).status).toBe(403);
      expect((await request(admin, "/api/invoices")).status).toBe(403);
    } finally {
      await setWorkspacePlan({ workspaceId: workspace.id, planId: "growth", assignedById: admin.userId });
    }
  });

  it("runs product, approval, portal acceptance, invoice, payments and PDFs end to end", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    const deal = await prismaUnscoped.deal.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;
    let productId: string | undefined;
    let quoteId: string | undefined;
    let invoiceId: string | undefined;

    try {
      const product = await apiJson<{
        record: { id: string; name: string; unitPriceMinor: number; currency: string };
      }>(admin, "/api/products", {
        method: "POST",
        json: {
          name: `Battery installation ${suffix}`,
          sku: `BAT-${suffix}`,
          description: "Turnkey battery storage installation",
          unitPriceMinor: 150_000,
          currency: "GBP",
          currencyDecimals: 2,
          taxRateBasisPoints: 2_000,
        },
      });
      productId = product.record.id;
      expect(product.record.unitPriceMinor).toBe(150_000);

      const quote = await apiJson<{ record: QuoteRecord }>(admin, "/api/quotes", {
        method: "POST",
        json: {
          dealId: deal.id,
          number: `Q-REV-${suffix}`,
          currency: "GBP",
          currencyDecimals: 2,
          validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString(),
          lines: [
            {
              description: product.record.name,
              quantityMilli: 2_000,
              unitPriceMinor: product.record.unitPriceMinor,
              taxRateBasisPoints: 2_000,
            },
          ],
        },
      });
      quoteId = quote.record.id;
      expect(quote.record.totalMinor).toBe(360_000);
      expect(quote.record.approvalStatus).toBe("not_required");

      const earlySend = await request(admin, `/api/quotes/${quote.record.id}/send`, { method: "POST" });
      expect(earlySend.status).toBe(400);

      const requested = await apiJson<{ record: QuoteRecord }>(
        admin,
        `/api/quotes/${quote.record.id}/submit-approval`,
        { method: "POST" },
      );
      expect(requested.record.approvalStatus).toBe("pending");

      const approved = await apiJson<{ record: QuoteRecord }>(
        admin,
        `/api/quotes/${quote.record.id}/approval`,
        { method: "POST", json: { decision: "approve" } },
      );
      expect(approved.record.approvalStatus).toBe("approved");

      const sent = await apiJson<{ record: QuoteRecord }>(admin, `/api/quotes/${quote.record.id}/send`, {
        method: "POST",
      });
      expect(sent.record.status).toBe("sent");
      expect(sent.record.publicToken).toBeTruthy();
      const token = sent.record.publicToken as string;

      const portalQuoteResponse = await request(null, `/api/portal/quotes/${token}`);
      expect(portalQuoteResponse.status).toBe(200);
      expect(portalQuoteResponse.headers.get("cache-control")).toContain("no-store");
      expect(portalQuoteResponse.headers.get("referrer-policy")).toBe("no-referrer");
      expect(portalQuoteResponse.headers.get("x-robots-tag")).toContain("noindex");
      const publicQuote = (await portalQuoteResponse.json()) as {
        record: { number: string; workspace: { name: string }; lines: { totalMinor: number }[] } & Record<
          string,
          unknown
        >;
      };
      expect(publicQuote.record.number).toBe(quote.record.number);
      expect(publicQuote.record.workspace.name).toBeTruthy();
      expect(publicQuote.record.lines[0]?.totalMinor).toBe(360_000);
      expect(publicQuote.record.workspaceId).toBeUndefined();
      expect(publicQuote.record.publicToken).toBeUndefined();
      expect(publicQuote.record.approvedById).toBeUndefined();
      expect((publicQuote.record.deal as Record<string, unknown> | undefined)?.amount).toBeUndefined();
      expect((await request(null, "/api/portal/quotes/not-a-real-token")).status).toBe(404);

      const portalQuotePdf = await request(null, `/api/portal/quotes/${token}/pdf`);
      expect(portalQuotePdf.status).toBe(200);
      expect(portalQuotePdf.headers.get("content-type")).toContain("application/pdf");
      expect(portalQuotePdf.headers.get("cache-control")).toContain("no-store");
      expect(await portalQuotePdf.text()).toStartWith("%PDF-1.4");

      const accepted = await apiJson<{ record: QuoteRecord }>(
        null,
        `/api/portal/quotes/${token}/accept`,
        { method: "POST" },
      );
      expect(accepted.record.status).toBe("accepted");

      const invoice = await apiJson<{ record: InvoiceRecord }>(
        admin,
        `/api/quotes/${quote.record.id}/convert`,
        {
          method: "POST",
          json: { number: `INV-REV-${suffix}`, dueAt: new Date(Date.now() + 30 * 86_400_000).toISOString() },
        },
      );
      invoiceId = invoice.record.id;
      expect(invoice.record.quoteId).toBe(quote.record.id);
      expect(invoice.record.totalMinor).toBe(360_000);
      expect(invoice.record.publicToken).toBeTruthy();
      expect((await request(admin, `/api/quotes/${quote.record.id}/convert`, {
        method: "POST",
        json: { number: `INV-DUP-${suffix}` },
      })).status).toBe(400);

      const invoiceToken = invoice.record.publicToken as string;
      const invoicePortalResponse = await request(null, `/api/portal/invoices/${invoiceToken}`);
      expect(invoicePortalResponse.status).toBe(200);
      expect(invoicePortalResponse.headers.get("cache-control")).toContain("no-store");
      expect(invoicePortalResponse.headers.get("referrer-policy")).toBe("no-referrer");
      const publicInvoice = (await invoicePortalResponse.json()) as {
        record: {
          number: string;
          outstandingMinor: number;
          workspace: { name: string };
        } & Record<string, unknown>;
      };
      expect(publicInvoice.record.number).toBe(invoice.record.number);
      expect(publicInvoice.record.outstandingMinor).toBe(360_000);
      expect(publicInvoice.record.workspace.name).toBeTruthy();
      expect(publicInvoice.record.workspaceId).toBeUndefined();
      expect(publicInvoice.record.publicToken).toBeUndefined();
      expect(publicInvoice.record.payments).toBeUndefined();

      const firstPayment = await apiJson<{
        payment: { amountMinor: number; method: string };
        record: InvoiceRecord;
      }>(admin, `/api/invoices/${invoice.record.id}/payments`, {
        method: "POST",
        json: { amountMinor: 100_000, method: "bank_transfer", reference: `BACS-${suffix}` },
      });
      expect(firstPayment.payment.amountMinor).toBe(100_000);
      expect(firstPayment.record.amountPaidMinor).toBe(100_000);
      expect(firstPayment.record.status).not.toBe("paid");

      expect((await request(admin, `/api/invoices/${invoice.record.id}/payments`, {
        method: "POST",
        json: { amountMinor: 260_001, method: "card" },
      })).status).toBe(400);

      const settled = await apiJson<{ record: InvoiceRecord }>(
        admin,
        `/api/invoices/${invoice.record.id}/payments`,
        { method: "POST", json: { amountMinor: 260_000, method: "card" } },
      );
      expect(settled.record.status).toBe("paid");
      expect(settled.record.amountPaidMinor).toBe(360_000);
      expect(settled.record.paidAt).not.toBeNull();
      const payments = await apiJson<{ rows: { amountMinor: number }[] }>(
        admin,
        `/api/invoices/${invoice.record.id}/payments`,
      );
      expect(payments.rows).toHaveLength(2);

      const quotePdf = await request(admin, `/api/quotes/${quote.record.id}/pdf`);
      expect(quotePdf.status).toBe(200);
      expect(quotePdf.headers.get("content-type")).toContain("application/pdf");
      expect(await quotePdf.text()).toStartWith("%PDF-1.4");

      const invoicePdf = await request(admin, `/api/invoices/${invoice.record.id}/pdf`);
      expect(invoicePdf.status).toBe(200);
      expect(await invoicePdf.text()).toStartWith("%PDF-1.4");
    } finally {
      if (invoiceId) await prismaUnscoped.invoice.deleteMany({ where: { id: invoiceId } });
      if (quoteId) await prismaUnscoped.quote.deleteMany({ where: { id: quoteId } });
      if (productId) await prismaUnscoped.product.deleteMany({ where: { id: productId } });
    }
  });

  it("clears a sent quote's portal link when its priced lines change", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    const deal = await prismaUnscoped.deal.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;
    let quoteId: string | undefined;

    try {
      const quote = await apiJson<{ record: QuoteRecord }>(admin, "/api/quotes", {
        method: "POST",
        json: {
          dealId: deal.id,
          number: `Q-LINK-${suffix}`,
          currency: "GBP",
          currencyDecimals: 2,
          lines: [{ description: "Draft scope", quantityMilli: 1_000, unitPriceMinor: 0 }],
        },
      });
      quoteId = quote.record.id;

      const sent = await apiJson<{ record: QuoteRecord }>(admin, `/api/quotes/${quote.record.id}/send`, {
        method: "POST",
      });
      expect(sent.record.status).toBe("sent");
      const oldToken = sent.record.publicToken as string;
      expect(oldToken).toBeTruthy();
      expect((await request(null, `/api/portal/quotes/${oldToken}`)).status).toBe(200);

      const edited = await apiJson<{ record: QuoteRecord & { sentAt: string | null } }>(
        admin,
        `/api/quotes/${quote.record.id}`,
        {
          method: "PATCH",
          json: {
            lines: [{ description: "Revised scope", quantityMilli: 1_000, unitPriceMinor: 2_500 }],
          },
        },
      );
      expect(edited.record.status).toBe("draft");
      expect(edited.record.approvalStatus).toBe("not_required");
      expect(edited.record.sentAt).toBeNull();
      expect(edited.record.publicToken).toBeNull();

      expect((await request(null, `/api/portal/quotes/${oldToken}`)).status).toBe(404);
      expect(
        (await request(null, `/api/portal/quotes/${oldToken}/accept`, { method: "POST" })).status,
      ).toBe(404);

      await apiJson(admin, `/api/quotes/${quote.record.id}/submit-approval`, { method: "POST" });
      await apiJson(admin, `/api/quotes/${quote.record.id}/approval`, {
        method: "POST",
        json: { decision: "approve" },
      });
      const resent = await apiJson<{ record: QuoteRecord }>(admin, `/api/quotes/${quote.record.id}/send`, {
        method: "POST",
      });
      const newToken = resent.record.publicToken as string;
      expect(newToken).toBeTruthy();
      expect(newToken).not.toBe(oldToken);
      expect((await request(null, `/api/portal/quotes/${newToken}`)).status).toBe(200);
      expect((await request(null, `/api/portal/quotes/${oldToken}`)).status).toBe(404);
    } finally {
      if (quoteId) await prismaUnscoped.quote.deleteMany({ where: { id: quoteId } });
    }
  });

  it("allows only one invoice for a quote under concurrent conversion", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    const deal = await prismaUnscoped.deal.findFirstOrThrow({ where: { workspaceId: workspace.id } });
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;
    let quoteId: string | undefined;

    try {
      const quote = await apiJson<{ record: QuoteRecord }>(admin, "/api/quotes", {
        method: "POST",
        json: {
          dealId: deal.id,
          number: `Q-RACE-${suffix}`,
          status: "accepted",
          currency: "GBP",
          currencyDecimals: 2,
          lines: [{ description: "Concurrent conversion scope", quantityMilli: 1_000, unitPriceMinor: 10_000 }],
        },
      });
      quoteId = quote.record.id;

      const responses = await Promise.all([
        request(admin, `/api/quotes/${quote.record.id}/convert`, {
          method: "POST",
          json: { number: `INV-RACE-A-${suffix}` },
        }),
        request(admin, `/api/quotes/${quote.record.id}/convert`, {
          method: "POST",
          json: { number: `INV-RACE-B-${suffix}` },
        }),
      ]);
      const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
      expect(statuses[0]).toBe(201);
      expect([400, 409]).toContain(statuses[1] as number);

      const invoices = await prismaUnscoped.invoice.findMany({ where: { quoteId } });
      expect(invoices).toHaveLength(1);
      expect([`INV-RACE-A-${suffix}`, `INV-RACE-B-${suffix}`]).toContain(invoices[0]?.number);

      await expect(
        (async () => {
          await prismaUnscoped.invoice.create({
            data: {
              workspaceId: workspace.id,
              quoteId,
              number: `INV-RACE-DUPLICATE-${suffix}`,
              currency: "GBP",
            },
          });
        })(),
      ).rejects.toThrow(/Unique constraint/i);
    } finally {
      if (quoteId) await prismaUnscoped.invoice.deleteMany({ where: { quoteId } });
      if (quoteId) await prismaUnscoped.quote.deleteMany({ where: { id: quoteId } });
    }
  });

  it("shows the same credit-adjusted balance in invoice lists and PDFs as the portal", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;
    let invoiceId: string | undefined;
    let creditNoteId: string | undefined;

    try {
      const invoice = await apiJson<{ record: InvoiceRecord & { publicToken: string } }>(
        admin,
        "/api/invoices",
        {
          method: "POST",
          json: {
            number: `INV-CREDIT-${suffix}`,
            currency: "GBP",
            currencyDecimals: 2,
            amountPaidMinor: 5_000,
            lines: [
              {
                description: "Credit-adjusted invoice",
                quantityMilli: 1_000,
                unitPriceMinor: 36_000,
              },
            ],
          },
        },
      );
      invoiceId = invoice.record.id;
      const credit = await createCreditNote({
        workspaceId: workspace.id,
        invoiceId,
        number: `CN-${suffix}`,
        currency: "GBP",
        lines: [
          {
            description: "Service credit",
            quantityMilli: 1_000,
            unitPriceMinor: -1_200,
          },
        ],
      });
      creditNoteId = credit.id;
      expect(credit.totalMinor).toBe(-1_200);

      const list = await apiJson<{
        rows: (InvoiceRecord & { creditsMinor: number; outstandingMinor: number })[];
      }>(admin, "/api/invoices");
      const listed = list.rows.find((row) => row.id === invoice.record.id);
      expect(listed).toMatchObject({
        amountPaidMinor: 5_000,
        creditsMinor: -1_200,
        outstandingMinor: 29_800,
      });

      const portal = await apiJson<{
        record: { creditsMinor: number; outstandingMinor: number };
      }>(null, `/api/portal/invoices/${invoice.record.publicToken}`);
      expect(portal.record).toMatchObject({ creditsMinor: -1_200, outstandingMinor: 29_800 });
      expect(listed?.outstandingMinor).toBe(portal.record.outstandingMinor);

      const pdf = await request(admin, `/api/invoices/${invoice.record.id}/pdf`);
      expect(pdf.status).toBe(200);
      const pdfText = await pdf.text();
      expect(pdfText).toContain("Credits");
      expect(pdfText).toContain("GBP 298.00");
    } finally {
      if (creditNoteId) await prismaUnscoped.creditNote.deleteMany({ where: { id: creditNoteId } });
      if (invoiceId) await prismaUnscoped.invoice.deleteMany({ where: { id: invoiceId } });
    }
  });

  it("keeps product catalogs and invoice payments inside their workspace", async () => {
    const suffix = `${run}-${crypto.randomUUID().slice(0, 6)}`;
    const foreign = await signupWorkspace(
      "Foreign Revenue Owner",
      `revenue.isolation.${suffix}@example.test`,
      `Foreign Revenue ${suffix}`,
    );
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
        notes: "Revenue isolation test",
      },
      update: { planId: "growth", status: "active" },
    });
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
      where: { users: { some: { id: admin.userId } } },
    });
    let ownerProductId: string | undefined;
    let foreignProductId: string | undefined;
    let invoiceId: string | undefined;

    try {
      const ownerProduct = await apiJson<{ record: { id: string; name: string } }>(
        admin,
        "/api/products",
        {
          method: "POST",
          json: {
            name: `Owner-only product ${suffix}`,
            sku: `OWN-${suffix}`,
            unitPriceMinor: 5_000,
            currency: "GBP",
            currencyDecimals: 2,
          },
        },
      );
      ownerProductId = ownerProduct.record.id;
      const foreignProduct = await apiJson<{ record: { id: string; name: string } }>(
        foreign,
        "/api/products",
        {
          method: "POST",
          json: {
            name: `Foreign-only product ${suffix}`,
            sku: `FOR-${suffix}`,
            unitPriceMinor: 7_000,
            currency: "GBP",
            currencyDecimals: 2,
          },
        },
      );
      foreignProductId = foreignProduct.record.id;

      const ownerCatalog = await apiJson<{ rows: { id: string; name: string }[] }>(
        admin,
        `/api/products?q=${suffix}`,
      );
      expect(ownerCatalog.rows.map((row) => row.id)).toContain(ownerProduct.record.id);
      expect(ownerCatalog.rows.map((row) => row.id)).not.toContain(foreignProduct.record.id);
      const foreignCatalog = await apiJson<{ rows: { id: string; name: string }[] }>(
        foreign,
        `/api/products?q=${suffix}`,
      );
      expect(foreignCatalog.rows.map((row) => row.id)).toContain(foreignProduct.record.id);
      expect(foreignCatalog.rows.map((row) => row.id)).not.toContain(ownerProduct.record.id);

      const invoice = await apiJson<{ record: { id: string; number: string } }>(
        admin,
        "/api/invoices",
        {
          method: "POST",
          json: {
            number: `INV-ISO-${suffix}`,
            currency: "GBP",
            currencyDecimals: 2,
            lines: [{ description: "Isolated invoice", quantityMilli: 1_000, unitPriceMinor: 1_000 }],
          },
        },
      );
      invoiceId = invoice.record.id;
      const payment = await apiJson<{ payment: { amountMinor: number } }>(
        admin,
        `/api/invoices/${invoice.record.id}/payments`,
        { method: "POST", json: { amountMinor: 400, method: "bank_transfer" } },
      );
      expect(payment.payment.amountMinor).toBe(400);
      const ownerPayments = await apiJson<{ rows: { id: string; amountMinor: number }[] }>(
        admin,
        `/api/invoices/${invoice.record.id}/payments`,
      );
      expect(ownerPayments.rows).toHaveLength(1);
      expect(ownerPayments.rows[0]?.amountMinor).toBe(400);

      expect((await request(foreign, `/api/invoices/${invoice.record.id}`)).status).toBe(404);
      expect((await request(foreign, `/api/invoices/${invoice.record.id}/payments`)).status).toBe(404);
      expect((await request(foreign, `/api/invoices/${invoice.record.id}/pdf`)).status).toBe(404);
      const foreignInvoices = await apiJson<{ rows: { id: string }[] }>(foreign, "/api/invoices");
      expect(foreignInvoices.rows.map((row) => row.id)).not.toContain(invoice.record.id);
      const ownerInvoices = await apiJson<{ rows: { id: string }[] }>(admin, "/api/invoices");
      expect(ownerInvoices.rows.map((row) => row.id)).toContain(invoice.record.id);
    } finally {
      if (invoiceId) await prismaUnscoped.payment.deleteMany({ where: { invoiceId } });
      if (invoiceId) await prismaUnscoped.invoice.deleteMany({ where: { id: invoiceId } });
      if (ownerProductId) await prismaUnscoped.product.deleteMany({ where: { id: ownerProductId } });
      if (foreignProductId) await prismaUnscoped.product.deleteMany({ where: { id: foreignProductId } });
    }
  });
});
