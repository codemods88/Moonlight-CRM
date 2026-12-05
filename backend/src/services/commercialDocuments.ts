import type { Prisma } from "@prisma/client";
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

export type UpdateQuoteInput = {
  workspaceId: string;
  dealId?: string | null;
  number?: string;
  currency?: string;
  currencyDecimals?: number;
  status?: string;
  notes?: string | null;
  validUntil?: Date | null;
  lines?: CommercialLineInput[];
};

export type UpdateInvoiceInput = UpdateQuoteInput & {
  quoteId?: string | null;
  issuedAt?: Date;
  dueAt?: Date | null;
  paidAt?: Date | null;
  amountPaidMinor?: number;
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
export async function updateQuoteDocument(quoteId: string, input: UpdateQuoteInput) {
  const existing = await prismaUnscoped.quote.findFirst({
    where: { id: quoteId, workspaceId: input.workspaceId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  if (!existing) throw new CommercialDocumentError("That quote could not be found.");
  if (input.dealId !== undefined && input.dealId !== null) {
    await assertDealInWorkspace(input.dealId, input.workspaceId);
  }
  const replacingLines = input.lines !== undefined;
  if (
    !replacingLines &&
    ((input.currency !== undefined && input.currency !== existing.currency) ||
      (input.currencyDecimals !== undefined && input.currencyDecimals !== existing.currencyDecimals))
  ) {
    throw new CommercialDocumentError("Changing currency requires replacement lines.");
  }
  const currency = input.currency ?? existing.currency;
  const lines = input.lines ?? existing.lines.map((line) => ({
    description: line.description,
    quantityMilli: line.quantityMilli,
    unitPriceMinor: line.unitPriceMinor,
    discountBasisPoints: line.discountBasisPoints,
    taxRateBasisPoints: line.taxRateBasisPoints,
    sortOrder: line.sortOrder,
  }));
  const calculated = documentData({
    workspaceId: input.workspaceId,
    number: input.number ?? existing.number,
    currency,
    currencyDecimals: input.currencyDecimals ?? existing.currencyDecimals,
    status: input.status ?? existing.status,
    lines,
  });
  const data: Prisma.QuoteUpdateInput = {
    number: input.number?.trim() ?? existing.number,
    currency,
    currencyDecimals: calculated.currencyDecimals,
    status: input.status ?? existing.status,
    subtotalMinor: calculated.subtotalMinor,
    discountMinor: calculated.discountMinor,
    taxMinor: calculated.taxMinor,
    totalMinor: calculated.totalMinor,
    notes: input.notes !== undefined ? input.notes : existing.notes,
  };
  if (input.validUntil !== undefined) data.validUntil = input.validUntil;
  if (input.dealId !== undefined) {
    data.deal = input.dealId ? { connect: { id: input.dealId } } : { disconnect: true };
  }
  if (replacingLines) data.lines = { deleteMany: {}, create: calculated.lines.create };
  return prisma.quote.update({
    where: { id: existing.id },
    data,
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}

export async function updateInvoiceDocument(invoiceId: string, input: UpdateInvoiceInput) {
  const existing = await prismaUnscoped.invoice.findFirst({
    where: { id: invoiceId, workspaceId: input.workspaceId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  if (!existing) throw new CommercialDocumentError("That invoice could not be found.");
  if (input.dealId !== undefined && input.dealId !== null) {
    await assertDealInWorkspace(input.dealId, input.workspaceId);
  }
  if (input.quoteId !== undefined && input.quoteId !== null) {
    await assertQuoteInWorkspace(input.quoteId, input.workspaceId);
  }
  const replacingLines = input.lines !== undefined;
  if (
    !replacingLines &&
    ((input.currency !== undefined && input.currency !== existing.currency) ||
      (input.currencyDecimals !== undefined && input.currencyDecimals !== existing.currencyDecimals))
  ) {
    throw new CommercialDocumentError("Changing currency requires replacement lines.");
  }
  const currency = input.currency ?? existing.currency;
  const lines = input.lines ?? existing.lines.map((line) => ({
    description: line.description,
    quantityMilli: line.quantityMilli,
    unitPriceMinor: line.unitPriceMinor,
    discountBasisPoints: line.discountBasisPoints,
    taxRateBasisPoints: line.taxRateBasisPoints,
    sortOrder: line.sortOrder,
  }));
  const calculated = documentData({
    workspaceId: input.workspaceId,
    number: input.number ?? existing.number,
    currency,
    currencyDecimals: input.currencyDecimals ?? existing.currencyDecimals,
    status: input.status ?? existing.status,
    lines,
  });
  const amountPaidMinor = input.amountPaidMinor ?? existing.amountPaidMinor;
  if (!Number.isSafeInteger(amountPaidMinor) || amountPaidMinor < 0) {
    throw new MoneyError("Amount paid must be a non-negative safe integer.");
  }
  if (amountPaidMinor > calculated.totalMinor) {
    throw new MoneyError("Amount paid cannot exceed the invoice total.");
  }
  const status = input.status ?? existing.status;
  const paidAt =
    input.paidAt !== undefined
      ? input.paidAt
      : status === "paid" && existing.status !== "paid"
        ? new Date()
        : status !== "paid" && existing.status === "paid"
          ? null
          : existing.paidAt;
  const data: Prisma.InvoiceUpdateInput = {
    number: input.number?.trim() ?? existing.number,
    currency,
    currencyDecimals: calculated.currencyDecimals,
    status,
    subtotalMinor: calculated.subtotalMinor,
    discountMinor: calculated.discountMinor,
    taxMinor: calculated.taxMinor,
    totalMinor: calculated.totalMinor,
    amountPaidMinor,
    notes: input.notes !== undefined ? input.notes : existing.notes,
    paidAt,
  };
  if (input.issuedAt !== undefined) data.issuedAt = input.issuedAt;
  if (input.dueAt !== undefined) data.dueAt = input.dueAt;
  if (input.dealId !== undefined) {
    data.deal = input.dealId ? { connect: { id: input.dealId } } : { disconnect: true };
  }
  if (input.quoteId !== undefined) {
    data.quote = input.quoteId ? { connect: { id: input.quoteId } } : { disconnect: true };
  }
  if (replacingLines) data.lines = { deleteMany: {}, create: calculated.lines.create };
  return prisma.invoice.update({
    where: { id: existing.id },
    data,
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}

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
