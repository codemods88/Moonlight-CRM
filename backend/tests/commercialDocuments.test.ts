import { beforeAll, describe, expect, it } from "bun:test";
import { getTestServer } from "./helpers";
import { prisma, prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import {
  createCreditNote,
  createInvoiceDocument,
  createQuoteDocument,
  invoiceReconciliation,
  updateInvoiceDocument,
} from "../src/services/commercialDocuments";

beforeAll(async () => {
  await getTestServer();
});

describe("commercial document storage", () => {
  it("stores quote totals and line snapshots in integer minor units", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
    const quote = await createQuoteDocument({
      workspaceId: workspace.id,
      number: "Q-2026-0001",
      currency: "GBP",
      currencyDecimals: 2,
      lines: [
        {
          description: "Panel installation",
          quantityMilli: 3_000,
          unitPriceMinor: 1_999,
          discountBasisPoints: 1_000,
          taxRateBasisPoints: 2_000,
        },
        {
          description: "Survey",
          quantityMilli: 1_000,
          unitPriceMinor: 7_500,
          taxRateBasisPoints: 2_000,
        },
      ],
    });

    expect(quote.currency).toBe("GBP");
    expect(quote.currencyDecimals).toBe(2);
    expect(quote.subtotalMinor).toBe(13_497);
    expect(quote.discountMinor).toBe(600);
    expect(quote.taxMinor).toBe(2_579);
    expect(quote.totalMinor).toBe(15_476);
    expect(quote.lines).toHaveLength(2);
    expect(quote.lines.every((line) => Number.isSafeInteger(line.totalMinor))).toBe(true);

    const stored = await prismaUnscoped.quote.findUniqueOrThrow({
      where: { id: quote.id },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });
    expect(stored.totalMinor).toBe(quote.totalMinor);
    expect(stored.lines[0]?.quantityMilli).toBe(3_000);
    expect(stored.lines[0]?.unitPriceMinor).toBe(1_999);
    expect(stored.lines[0]?.discountMinor).toBe(600);
  });

  it("stores invoice line totals and paid amounts without decimals", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
    const invoice = await createInvoiceDocument({
      workspaceId: workspace.id,
      number: "INV-2026-0001",
      currency: "EUR",
      currencyDecimals: 2,
      amountPaidMinor: 2_500,
      dueAt: new Date("2026-12-31T00:00:00.000Z"),
      lines: [
        {
          description: "Monitoring",
          quantityMilli: 2_500,
          unitPriceMinor: 1_200,
          taxRateBasisPoints: 1_900,
        },
      ],
    });

    expect(invoice.subtotalMinor).toBe(3_000);
    expect(invoice.discountMinor).toBe(0);
    expect(invoice.taxMinor).toBe(570);
    expect(invoice.totalMinor).toBe(3_570);
    expect(invoice.amountPaidMinor).toBe(2_500);
    expect(invoice.lines[0]?.totalMinor).toBe(3_570);

    const stored = await prismaUnscoped.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { lines: true },
    });
    expect(stored.totalMinor).toBe(3_570);
    expect(stored.amountPaidMinor).toBe(2_500);
    expect(stored.currencyDecimals).toBe(2);
  });

  it("rejects foreign deal and quote links and scopes cross-tenant reads", async () => {
    const source = await prismaUnscoped.workspace.findFirstOrThrow();
    const deal = await prismaUnscoped.deal.findFirstOrThrow({ where: { workspaceId: source.id } });
    const foreign = await prismaUnscoped.workspace.create({
      data: { name: "Foreign Workspace", slug: `foreign-${crypto.randomUUID()}` },
    });
    const suffix = crypto.randomUUID().slice(0, 8);
    const lines = [{ description: "Consulting", quantityMilli: 1_000, unitPriceMinor: 10_000 }];

    const quote = await createQuoteDocument({
      workspaceId: source.id,
      dealId: deal.id,
      number: `Q-TENANT-${suffix}`,
      currency: "GBP",
      lines,
    });
    const invoice = await createInvoiceDocument({
      workspaceId: source.id,
      quoteId: quote.id,
      number: `INV-TENANT-${suffix}`,
      currency: "GBP",
      lines,
    });

    await expect(
      createQuoteDocument({
        workspaceId: foreign.id,
        dealId: deal.id,
        number: `Q-FOREIGN-${suffix}`,
        currency: "GBP",
        lines,
      }),
    ).rejects.toThrow("Deal must belong to the same workspace as the document.");
    await expect(
      createInvoiceDocument({
        workspaceId: foreign.id,
        dealId: deal.id,
        number: `INV-FOREIGN-DEAL-${suffix}`,
        currency: "GBP",
        lines,
      }),
    ).rejects.toThrow("Deal must belong to the same workspace as the document.");
    await expect(
      createInvoiceDocument({
        workspaceId: foreign.id,
        quoteId: quote.id,
        number: `INV-FOREIGN-QUOTE-${suffix}`,
        currency: "GBP",
        lines,
      }),
    ).rejects.toThrow("Quote must belong to the same workspace as the invoice.");

    await runWithWorkspace(foreign.id, async () => {
      expect(await prisma.quote.findMany({ where: { id: quote.id } })).toHaveLength(0);
      expect(await prisma.quote.findUnique({ where: { id: quote.id } })).toBeNull();
      expect(await prisma.invoice.findUnique({ where: { id: invoice.id } })).toBeNull();
      const foreignQuoteUpdate = await Promise.resolve(
        prisma.quote.update({ where: { id: quote.id }, data: { notes: "hijacked" } }),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(foreignQuoteUpdate).toBeInstanceOf(Error);
      const foreignInvoiceUpdate = await Promise.resolve(
        prisma.invoice.update({ where: { id: invoice.id }, data: { notes: "hijacked" } }),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(foreignInvoiceUpdate).toBeInstanceOf(Error);
      expect(await prisma.invoice.findMany({ where: { id: invoice.id } })).toHaveLength(0);
    });

    const stored = await prismaUnscoped.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(stored.workspaceId).toBe(source.id);
    expect(stored.dealId).toBe(deal.id);
    expect(stored.notes).toBeNull();
  });

  it("stores negative credit notes and reconciles the invoice balance", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
    const suffix = crypto.randomUUID().slice(0, 8);
    const invoice = await createInvoiceDocument({
      workspaceId: workspace.id,
      number: `INV-CREDIT-${suffix}`,
      currency: "GBP",
      currencyDecimals: 2,
      amountPaidMinor: 1_000,
      lines: [{ description: "Monitoring", quantityMilli: 3_000, unitPriceMinor: 1_000, taxRateBasisPoints: 2_000 }],
    });
    expect(invoice.totalMinor).toBe(3_600);

    const credit = await createCreditNote({
      workspaceId: workspace.id,
      invoiceId: invoice.id,
      number: `CN-${suffix}`,
      currency: "GBP",
      notes: "Service credit",
      lines: [
        {
          description: "Monitoring credit",
          quantityMilli: 1_000,
          unitPriceMinor: -1_000,
          taxRateBasisPoints: 2_000,
        },
      ],
    });
    expect(credit.status).toBe("issued");
    expect(credit.subtotalMinor).toBe(-1_000);
    expect(credit.discountMinor).toBe(0);
    expect(credit.taxMinor).toBe(-200);
    expect(credit.totalMinor).toBe(-1_200);
    expect(credit.lines[0]?.totalMinor).toBe(-1_200);

    const stored = await prismaUnscoped.creditNote.findUniqueOrThrow({
      where: { id: credit.id },
      include: { lines: true },
    });
    expect(stored.invoiceId).toBe(invoice.id);
    expect(stored.totalMinor).toBe(-1_200);

    expect(await invoiceReconciliation(invoice.id, workspace.id)).toEqual({
      invoiceTotalMinor: 3_600,
      creditsMinor: -1_200,
      amountPaidMinor: 1_000,
      outstandingMinor: 1_400,
    });

    await expect(
      createCreditNote({
        workspaceId: workspace.id,
        invoiceId: invoice.id,
        number: `CN-OVER-${suffix}`,
        currency: "GBP",
        lines: [{ description: "Too much", quantityMilli: 1_000, unitPriceMinor: -5_000 }],
      }),
    ).rejects.toThrow("A credit note cannot exceed the invoice balance.");
    await expect(
      createCreditNote({
        workspaceId: workspace.id,
        invoiceId: invoice.id,
        number: `CN-POSITIVE-${suffix}`,
        currency: "GBP",
        lines: [{ description: "Wrong sign", quantityMilli: 1_000, unitPriceMinor: 100 }],
      }),
    ).rejects.toThrow("A credit note total cannot be positive.");
    await expect(
      createCreditNote({
        workspaceId: workspace.id,
        invoiceId: invoice.id,
        number: `CN-CURRENCY-${suffix}`,
        currency: "EUR",
        lines: [{ description: "Credit", quantityMilli: 1_000, unitPriceMinor: -100 }],
      }),
    ).rejects.toThrow("Credit notes must use the invoice's currency snapshot.");

    await expect(
      updateInvoiceDocument(invoice.id, {
        workspaceId: workspace.id,
        amountPaidMinor: 2_500,
      }),
    ).rejects.toThrow("Amount paid cannot exceed the invoice total.");
    const settled = await updateInvoiceDocument(invoice.id, {
      workspaceId: workspace.id,
      amountPaidMinor: 2_400,
    });
    expect(settled.amountPaidMinor).toBe(2_400);
    expect(await invoiceReconciliation(invoice.id, workspace.id)).toMatchObject({
      creditsMinor: -1_200,
      amountPaidMinor: 2_400,
      outstandingMinor: 0,
    });

    const foreign = await prismaUnscoped.workspace.create({
      data: { name: "Foreign Credit Workspace", slug: `foreign-credit-${crypto.randomUUID()}` },
    });
    await expect(
      createCreditNote({
        workspaceId: foreign.id,
        invoiceId: invoice.id,
        number: `CN-FOREIGN-${suffix}`,
        currency: "GBP",
        lines: [{ description: "Foreign", quantityMilli: 1_000, unitPriceMinor: -100 }],
      }),
    ).rejects.toThrow("That invoice could not be found.");
    await runWithWorkspace(foreign.id, async () => {
      expect(await prisma.creditNote.findMany({ where: { id: credit.id } })).toHaveLength(0);
      expect(await prisma.creditNote.findUnique({ where: { id: credit.id } })).toBeNull();
    });

    await prismaUnscoped.creditNote.update({ where: { id: credit.id }, data: { status: "void" } });
    expect(await invoiceReconciliation(invoice.id, workspace.id)).toMatchObject({
      creditsMinor: 0,
      amountPaidMinor: 2_400,
      outstandingMinor: 1_200,
    });
  });

  it("allows negative invoice totals but not payments against them", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
    const suffix = crypto.randomUUID().slice(0, 8);
    const creditInvoice = await createInvoiceDocument({
      workspaceId: workspace.id,
      number: `INV-NEGATIVE-${suffix}`,
      currency: "GBP",
      lines: [{ description: "Refund", quantityMilli: 1_000, unitPriceMinor: -1_000 }],
    });
    expect(creditInvoice.totalMinor).toBe(-1_000);
    await expect(
      createInvoiceDocument({
        workspaceId: workspace.id,
        number: `INV-NEGATIVE-PAID-${suffix}`,
        currency: "GBP",
        amountPaidMinor: 1,
        lines: [{ description: "Refund", quantityMilli: 1_000, unitPriceMinor: -1_000 }],
      }),
    ).rejects.toThrow("Amount paid cannot exceed the invoice total.");
  });

  it("rejects overpayment and invalid currency snapshots", async () => {
    const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
    await expect(
      createInvoiceDocument({
        workspaceId: workspace.id,
        number: "INV-2026-0002",
        currency: "GBP",
        currencyDecimals: 2,
        amountPaidMinor: 3_571,
        lines: [{ description: "Monitoring", quantityMilli: 2_500, unitPriceMinor: 1_200 }],
      }),
    ).rejects.toThrow("Amount paid cannot exceed the invoice total.");
    await expect(
      createQuoteDocument({
        workspaceId: workspace.id,
        number: "Q-2026-0002",
        currency: "gbp",
        lines: [{ description: "Survey", quantityMilli: 1_000, unitPriceMinor: 100 }],
      }),
    ).rejects.toThrow("Currency must be a three-letter uppercase code.");
  });
});
