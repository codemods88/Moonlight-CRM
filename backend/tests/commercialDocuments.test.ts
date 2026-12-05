import { beforeAll, describe, expect, it } from "bun:test";
import { getTestServer } from "./helpers";
import { prismaUnscoped } from "../src/lib/prisma";
import { createInvoiceDocument, createQuoteDocument } from "../src/services/commercialDocuments";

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
