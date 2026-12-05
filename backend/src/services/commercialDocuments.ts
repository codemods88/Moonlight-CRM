import { prisma, prismaUnscoped } from "../lib/prisma";
import {
  MoneyError,
  assertCurrencySnapshot,
  calculateDocument,
  calculateLine,
  type MoneyLineInput,
} from "../lib/money";

export class CommercialDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommercialDocumentError";
  }
}

export type CommercialLineInput = MoneyLineInput & {
  description: string;
  sortOrder?: number;
};

export type CreateQuoteInput = {
  workspaceId: string;
  dealId?: string | null;
  number: string;
  currency: string;
  currencyDecimals?: number;
  status?: string;
  notes?: string | null;
  validUntil?: Date | null;
  lines: CommercialLineInput[];
};

export type CreateInvoiceInput = {
  workspaceId: string;
  dealId?: string | null;
  quoteId?: string | null;
  number: string;
  currency: string;
  currencyDecimals?: number;
  status?: string;
  notes?: string | null;
  dueAt?: Date | null;
  issuedAt?: Date;
  amountPaidMinor?: number;
  lines: CommercialLineInput[];
};

async function assertDealInWorkspace(dealId: string, workspaceId: string): Promise<void> {
  const deal = await prismaUnscoped.deal.findFirst({
    where: { id: dealId, workspaceId },
    select: { id: true },
  });
  if (!deal) throw new CommercialDocumentError("Deal must belong to the same workspace as the document.");
}

async function assertQuoteInWorkspace(quoteId: string, workspaceId: string): Promise<void> {
  const quote = await prismaUnscoped.quote.findFirst({
    where: { id: quoteId, workspaceId },
    select: { id: true },
  });
  if (!quote) throw new CommercialDocumentError("Quote must belong to the same workspace as the invoice.");
}

function documentData(input: {
  workspaceId: string;
  number: string;
  currency: string;
  currencyDecimals?: number;
  status?: string;
  notes?: string | null;
  lines: CommercialLineInput[];
}) {
  const currencyDecimals = input.currencyDecimals ?? 2;
  assertCurrencySnapshot(input.currency, currencyDecimals);
  if (input.number.trim().length === 0) throw new MoneyError("Document number is required.");
  const totals = calculateDocument(input.lines);
  return {
    currencyDecimals,
    status: input.status ?? "draft",
    ...totals,
    lines: {
      create: input.lines.map((line, index) => ({
        ...calculateLine(line),
        description: line.description,
        sortOrder: line.sortOrder ?? index,
      })),
    },
  };
}

/**
 * Persist a quote and its calculated line snapshots in one transaction.
 * Callers must pass already-validated integer minor-unit prices; this function
 * never accepts or derives floating-point money.
 */
export async function createQuoteDocument(input: CreateQuoteInput) {
  if (input.dealId) await assertDealInWorkspace(input.dealId, input.workspaceId);
  return prisma.quote.create({
    data: {
      workspaceId: input.workspaceId,
      dealId: input.dealId ?? null,
      number: input.number.trim(),
      notes: input.notes ?? null,
      validUntil: input.validUntil ?? null,
      currency: input.currency,
      ...documentData(input),
    },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}

/** Persist an invoice and its calculated line snapshots in one transaction. */
export async function createInvoiceDocument(input: CreateInvoiceInput) {
  if (input.dealId) await assertDealInWorkspace(input.dealId, input.workspaceId);
  if (input.quoteId) await assertQuoteInWorkspace(input.quoteId, input.workspaceId);
  const amountPaidMinor = input.amountPaidMinor ?? 0;
  if (!Number.isSafeInteger(amountPaidMinor) || amountPaidMinor < 0) {
    throw new MoneyError("Amount paid must be a non-negative safe integer.");
  }
  const data = documentData(input);
  if (amountPaidMinor > data.totalMinor) {
    throw new MoneyError("Amount paid cannot exceed the invoice total.");
  }
  return prisma.invoice.create({
    data: {
      workspaceId: input.workspaceId,
      dealId: input.dealId ?? null,
      quoteId: input.quoteId ?? null,
      number: input.number.trim(),
      notes: input.notes ?? null,
      dueAt: input.dueAt ?? null,
      issuedAt: input.issuedAt ?? new Date(),
      amountPaidMinor,
      currency: input.currency,
      ...data,
    },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}
