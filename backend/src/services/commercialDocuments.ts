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

export type CreateCreditNoteInput = {
  workspaceId: string;
  invoiceId: string;
  number: string;
  currency: string;
  currencyDecimals?: number;
  status?: string;
  notes?: string | null;
  issuedAt?: Date;
  lines: CommercialLineInput[];
};

export type CreateInvoiceInput = {
  workspaceId: string;
  dealId?: string | null;
  quoteId?: string | null;
  publicToken?: string | null;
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
  // Any change to priced lines or the currency invalidates an earlier approval
  // and returns a sent quote to draft, so its existing portal link cannot be
  // accepted against content that was never approved.
  if (replacingLines || currency !== existing.currency || calculated.currencyDecimals !== existing.currencyDecimals) {
    data.approvalStatus = "not_required";
    data.approvedById = null;
    data.approvedAt = null;
    if (existing.status === "sent") {
      data.status = "draft";
      data.sentAt = null;
      data.publicToken = null;
    }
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
  const creditsMinor = await invoiceActiveCreditsMinor(existing.id, input.workspaceId);
  const payableMinor = Math.max(0, calculated.totalMinor + creditsMinor);
  if (amountPaidMinor > payableMinor) {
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
  if (amountPaidMinor > Math.max(0, data.totalMinor)) {
    throw new MoneyError("Amount paid cannot exceed the invoice total.");
  }
  return prisma.invoice.create({
    data: {
      workspaceId: input.workspaceId,
      dealId: input.dealId ?? null,
      quoteId: input.quoteId ?? null,
      publicToken: input.publicToken ?? null,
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

/**
 * Sum the credits that currently reduce an invoice's balance. Credit-note
 * totals are negative, so adding this sum to the invoice total gives the net
 * amount still collectable before payments. Voided notes are excluded.
 */
export async function invoiceActiveCreditsMinor(
  invoiceId: string,
  workspaceId: string,
): Promise<number> {
  const result = await prismaUnscoped.creditNote.aggregate({
    where: { invoiceId, workspaceId, status: { not: "void" } },
    _sum: { totalMinor: true },
  });
  return result._sum.totalMinor ?? 0;
}

/** One balance calculation for the invoice list, PDFs, portal and payments. */
export function creditAdjustedOutstanding(
  invoiceTotalMinor: number,
  creditsMinor: number,
  amountPaidMinor: number,
): number {
  return invoiceTotalMinor + creditsMinor - amountPaidMinor;
}

export type InvoiceReconciliation = {
  invoiceTotalMinor: number;
  creditsMinor: number;
  amountPaidMinor: number;
  outstandingMinor: number;
};

/** Reconcile an invoice total, non-void credits and payments. */
export async function invoiceReconciliation(
  invoiceId: string,
  workspaceId: string,
): Promise<InvoiceReconciliation> {
  const invoice = await prismaUnscoped.invoice.findFirst({
    where: { id: invoiceId, workspaceId },
    select: { totalMinor: true, amountPaidMinor: true },
  });
  if (!invoice) throw new CommercialDocumentError("That invoice could not be found.");
  const creditsMinor = await invoiceActiveCreditsMinor(invoiceId, workspaceId);
  return {
    invoiceTotalMinor: invoice.totalMinor,
    creditsMinor,
    amountPaidMinor: invoice.amountPaidMinor,
    outstandingMinor: creditAdjustedOutstanding(
      invoice.totalMinor,
      creditsMinor,
      invoice.amountPaidMinor,
    ),
  };
}

/**
 * Persist a credit note against an invoice. Credit-note totals are negative,
 * must match the invoice currency snapshot, and may not reduce the outstanding
 * balance below zero. Every line snapshot is stored in one transaction.
 */
export async function createCreditNote(input: CreateCreditNoteInput) {
  const invoice = await prismaUnscoped.invoice.findFirst({
    where: { id: input.invoiceId, workspaceId: input.workspaceId },
    select: { id: true, currency: true, currencyDecimals: true, totalMinor: true },
  });
  if (!invoice) throw new CommercialDocumentError("That invoice could not be found.");
  if (input.currency !== invoice.currency || (input.currencyDecimals ?? 2) !== invoice.currencyDecimals) {
    throw new CommercialDocumentError("Credit notes must use the invoice's currency snapshot.");
  }
  const data = documentData({
    ...input,
    status: input.status ?? "issued",
  });
  if (data.totalMinor > 0) {
    throw new CommercialDocumentError("A credit note total cannot be positive.");
  }
  const creditsMinor = await invoiceActiveCreditsMinor(invoice.id, input.workspaceId);
  const availableCreditMinor = Math.max(0, invoice.totalMinor + creditsMinor);
  if (data.totalMinor < -availableCreditMinor) {
    throw new CommercialDocumentError("A credit note cannot exceed the invoice balance.");
  }
  return prisma.creditNote.create({
    data: {
      workspaceId: input.workspaceId,
      invoiceId: invoice.id,
      number: input.number.trim(),
      notes: input.notes ?? null,
      issuedAt: input.issuedAt ?? new Date(),
      currency: input.currency,
      ...data,
    },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
}
