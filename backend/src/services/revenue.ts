import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prismaUnscoped } from "../lib/prisma";
import { MoneyError } from "../lib/money";
import {
  CommercialDocumentError,
  createInvoiceDocument,
  creditAdjustedOutstanding,
  invoiceActiveCreditsMinor,
  type CommercialLineInput,
} from "./commercialDocuments";

export const APPROVAL_STATUSES = ["not_required", "pending", "approved", "rejected"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "cheque", "other"] as const;

const CLOSED_QUOTE_STATUSES = new Set(["accepted", "declined", "expired"]);

function quoteIsOpen(status: string): boolean {
  return !CLOSED_QUOTE_STATUSES.has(status);
}

const customerDealSelect = {
  id: true,
  name: true,
  primaryContact: { select: { firstName: true, lastName: true, email: true } },
  company: { select: { id: true, name: true } },
} satisfies Prisma.DealSelect;

export const quoteCustomerInclude = {
  lines: { orderBy: { sortOrder: "asc" } },
  deal: { select: customerDealSelect },
} satisfies Prisma.QuoteInclude;

export const invoiceCustomerInclude = {
  lines: { orderBy: { sortOrder: "asc" } },
  deal: { select: customerDealSelect },
  quote: { select: { id: true, number: true } },
} satisfies Prisma.InvoiceInclude;

export const quoteWorkspaceInclude = {
  ...quoteCustomerInclude,
  workspace: { select: { name: true } },
} satisfies Prisma.QuoteInclude;

export const invoiceWorkspaceInclude = {
  ...invoiceCustomerInclude,
  workspace: { select: { name: true } },
} satisfies Prisma.InvoiceInclude;

export type PortalQuote = Prisma.QuoteGetPayload<{ include: typeof quoteWorkspaceInclude }>;
export type PortalInvoice = Prisma.InvoiceGetPayload<{ include: typeof invoiceWorkspaceInclude }> & {
  creditsMinor: number;
  outstandingMinor: number;
};

type PortalLine = {
  description: string;
  quantityMilli: number;
  unitPriceMinor: number;
  totalMinor: number;
};

function publicPortalLines(lines: PortalLine[]) {
  return lines.map((line) => ({
    description: line.description,
    quantityMilli: line.quantityMilli,
    unitPriceMinor: line.unitPriceMinor,
    totalMinor: line.totalMinor,
  }));
}

function publicPortalDeal(deal: NonNullable<PortalQuote["deal"]> | NonNullable<PortalInvoice["deal"]>) {
  const contact = deal.primaryContact;
  return {
    name: deal.name,
    primaryContact: contact ? { firstName: contact.firstName, lastName: contact.lastName } : null,
    company: deal.company ? { name: deal.company.name } : null,
  };
}

/** Only fields the customer-facing portal needs; never internal IDs, tokens or audit fields. */
export function publicPortalQuote(quote: PortalQuote) {
  return {
    number: quote.number,
    status: quote.status,
    currency: quote.currency,
    currencyDecimals: quote.currencyDecimals,
    subtotalMinor: quote.subtotalMinor,
    discountMinor: quote.discountMinor,
    taxMinor: quote.taxMinor,
    totalMinor: quote.totalMinor,
    notes: quote.notes,
    validUntil: quote.validUntil,
    lines: publicPortalLines(quote.lines),
    workspace: { name: quote.workspace.name },
    deal: quote.deal ? publicPortalDeal(quote.deal) : null,
  };
}

/** Invoice projection for the portal, including credit-adjusted balance. */
export function publicPortalInvoice(invoice: PortalInvoice) {
  return {
    number: invoice.number,
    status: invoice.status,
    currency: invoice.currency,
    currencyDecimals: invoice.currencyDecimals,
    subtotalMinor: invoice.subtotalMinor,
    discountMinor: invoice.discountMinor,
    taxMinor: invoice.taxMinor,
    totalMinor: invoice.totalMinor,
    amountPaidMinor: invoice.amountPaidMinor,
    creditsMinor: invoice.creditsMinor,
    outstandingMinor: invoice.outstandingMinor,
    notes: invoice.notes,
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    lines: publicPortalLines(invoice.lines),
    workspace: { name: invoice.workspace.name },
    deal: invoice.deal ? publicPortalDeal(invoice.deal) : null,
  };
}

export function newPortalToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export async function submitQuoteApproval(quoteId: string, workspaceId: string) {
  const quote = await prismaUnscoped.quote.findFirst({
    where: { id: quoteId, workspaceId },
    select: { id: true, status: true, approvalStatus: true },
  });
  if (!quote) throw new CommercialDocumentError("That quote could not be found.");
  if (!quoteIsOpen(quote.status)) {
    throw new CommercialDocumentError("That quote is no longer open for approval.");
  }
  return prismaUnscoped.quote.update({
    where: { id: quote.id },
    data: { approvalStatus: "pending", approvedById: null, approvedAt: null },
    include: quoteCustomerInclude,
  });
}

export async function decideQuoteApproval(options: {
  quoteId: string;
  workspaceId: string;
  decision: "approve" | "reject";
  userId: string;
}) {
  const quote = await prismaUnscoped.quote.findFirst({
    where: { id: options.quoteId, workspaceId: options.workspaceId },
    select: { id: true, approvalStatus: true },
  });
  if (!quote) throw new CommercialDocumentError("That quote could not be found.");
  if (quote.approvalStatus !== "pending") {
    throw new CommercialDocumentError("This quote is not waiting for approval.");
  }
  return prismaUnscoped.quote.update({
    where: { id: quote.id },
    data: {
      approvalStatus: options.decision === "approve" ? "approved" : "rejected",
      approvedById: options.userId,
      approvedAt: new Date(),
    },
    include: quoteCustomerInclude,
  });
}

/**
 * Sends a quote to its public portal. A positive quote needs an approved
 * approval record first; zero-value and credit quotes can be sent directly.
 */
export async function sendQuote(quoteId: string, workspaceId: string) {
  const quote = await prismaUnscoped.quote.findFirst({
    where: { id: quoteId, workspaceId },
    select: {
      id: true,
      status: true,
      totalMinor: true,
      approvalStatus: true,
      publicToken: true,
    },
  });
  if (!quote) throw new CommercialDocumentError("That quote could not be found.");
  if (!quoteIsOpen(quote.status)) {
    throw new CommercialDocumentError("That quote is no longer open to send.");
  }
  if (quote.totalMinor > 0 && quote.approvalStatus !== "approved") {
    throw new CommercialDocumentError("Approve this quote before sending it to the customer.");
  }
  return prismaUnscoped.quote.update({
    where: { id: quote.id },
    data: {
      status: "sent",
      sentAt: new Date(),
      publicToken: quote.publicToken ?? newPortalToken(),
    },
    include: quoteCustomerInclude,
  });
}

export async function quoteForPortal(token: string): Promise<PortalQuote> {
  const quote = await prismaUnscoped.quote.findUnique({
    where: { publicToken: token },
    include: quoteWorkspaceInclude,
  });
  if (!quote) throw new CommercialDocumentError("That quote link is invalid or has expired.");
  if (quote.validUntil && quote.validUntil.getTime() < Date.now() && quote.status === "sent") {
    await prismaUnscoped.quote.update({ where: { id: quote.id }, data: { status: "expired" } });
    quote.status = "expired";
  }
  return quote;
}

export async function acceptQuoteByToken(token: string) {
  const quote = await quoteForPortal(token);
  if (quote.status === "accepted") return quote;
  if (quote.status !== "sent") {
    throw new CommercialDocumentError("This quote can no longer be accepted. Ask the sender for a new link.");
  }
  return prismaUnscoped.quote.update({
    where: { id: quote.id },
    data: { status: "accepted", acceptedAt: new Date() },
    include: quoteWorkspaceInclude,
  });
}

/**
 * Create exactly one invoice from an accepted quote. Line descriptions and
 * calculated totals are copied as snapshots; later quote edits cannot change
 * the issued invoice.
 */
export async function convertQuoteToInvoice(options: {
  quoteId: string;
  workspaceId: string;
  number: string;
  dueAt?: Date | null;
}) {
  const quote = await prismaUnscoped.quote.findFirst({
    where: { id: options.quoteId, workspaceId: options.workspaceId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
  });
  if (!quote) throw new CommercialDocumentError("That quote could not be found.");
  if (quote.status !== "accepted") {
    throw new CommercialDocumentError("The customer must accept the quote before it can be invoiced.");
  }
  const existing = await prismaUnscoped.invoice.findFirst({
    where: { quoteId: quote.id, workspaceId: options.workspaceId },
    select: { id: true, number: true },
  });
  if (existing) {
    throw new CommercialDocumentError(`This quote was already invoiced as ${existing.number}.`);
  }
  const lines: CommercialLineInput[] = quote.lines.map((line) => ({
    description: line.description,
    quantityMilli: line.quantityMilli,
    unitPriceMinor: line.unitPriceMinor,
    discountBasisPoints: line.discountBasisPoints,
    taxRateBasisPoints: line.taxRateBasisPoints,
    sortOrder: line.sortOrder,
  }));
  return createInvoiceDocument({
    workspaceId: options.workspaceId,
    dealId: quote.dealId,
    quoteId: quote.id,
    number: options.number,
    currency: quote.currency,
    currencyDecimals: quote.currencyDecimals,
    notes: quote.notes,
    dueAt: options.dueAt ?? new Date(Date.now() + 30 * 86_400_000),
    publicToken: newPortalToken(),
    lines,
  });
}

export async function invoiceForPortal(token: string): Promise<PortalInvoice> {
  const invoice = await prismaUnscoped.invoice.findUnique({
    where: { publicToken: token },
    include: invoiceWorkspaceInclude,
  });
  if (!invoice) throw new CommercialDocumentError("That invoice link is invalid or has expired.");
  const creditsMinor = await invoiceActiveCreditsMinor(invoice.id, invoice.workspaceId);
  return {
    ...invoice,
    creditsMinor,
    outstandingMinor: creditAdjustedOutstanding(
      invoice.totalMinor,
      creditsMinor,
      invoice.amountPaidMinor,
    ),
  };
}

export type RecordPaymentInput = {
  workspaceId: string;
  invoiceId: string;
  amountMinor: number;
  method: string;
  reference?: string | null;
  notes?: string | null;
  receivedAt?: Date;
  createdById?: string | null;
};

/**
 * Record a receipt, update the invoice's cached paid total, and settle it when
 * the balance reaches zero. The check and writes share one transaction so two
 * concurrent receipts cannot overpay the invoice.
 */
export async function recordInvoicePayment(input: RecordPaymentInput) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new MoneyError("Payment amount must be a positive integer in minor units.");
  }
  if (!PAYMENT_METHODS.includes(input.method as (typeof PAYMENT_METHODS)[number])) {
    throw new CommercialDocumentError("Choose a valid payment method.");
  }
  return prismaUnscoped.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({
      where: { id: input.invoiceId, workspaceId: input.workspaceId },
    });
    if (!invoice) throw new CommercialDocumentError("That invoice could not be found.");
    if (invoice.status === "void") throw new CommercialDocumentError("Void invoices cannot receive payments.");
    const credit = await tx.creditNote.aggregate({
      where: { invoiceId: invoice.id, workspaceId: input.workspaceId, status: { not: "void" } },
      _sum: { totalMinor: true },
    });
    const creditsMinor = credit._sum.totalMinor ?? 0;
    const outstandingMinor = creditAdjustedOutstanding(
      invoice.totalMinor,
      creditsMinor,
      invoice.amountPaidMinor,
    );
    if (input.amountMinor > outstandingMinor) {
      throw new MoneyError("Payment amount cannot exceed the invoice balance.");
    }
    const payment = await tx.payment.create({
      data: {
        workspaceId: input.workspaceId,
        invoiceId: invoice.id,
        amountMinor: input.amountMinor,
        currency: invoice.currency,
        currencyDecimals: invoice.currencyDecimals,
        method: input.method,
        reference: input.reference?.trim() || null,
        notes: input.notes?.trim() || null,
        receivedAt: input.receivedAt ?? new Date(),
        createdById: input.createdById ?? null,
      },
    });
    const amountPaidMinor = invoice.amountPaidMinor + input.amountMinor;
    const paid = amountPaidMinor >= invoice.totalMinor + creditsMinor;
    const updated = await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        amountPaidMinor,
        status: paid ? "paid" : invoice.status,
        paidAt: paid ? (invoice.paidAt ?? new Date()) : null,
      },
      include: invoiceCustomerInclude,
    });
    return { payment, invoice: updated };
  });
}
