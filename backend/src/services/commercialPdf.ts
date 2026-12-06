import type { Prisma } from "@prisma/client";
import { renderDocumentPdf } from "../lib/documentPdf";
import { creditAdjustedOutstanding } from "./commercialDocuments";
import { invoiceWorkspaceInclude, quoteWorkspaceInclude } from "./revenue";

export const quotePdfInclude = quoteWorkspaceInclude;
export const invoicePdfInclude = invoiceWorkspaceInclude;

type QuotePdfRecord = Prisma.QuoteGetPayload<{ include: typeof quotePdfInclude }>;
type InvoicePdfRecord = Prisma.InvoiceGetPayload<{ include: typeof invoicePdfInclude }>;

function customerName(record: QuotePdfRecord | InvoicePdfRecord): string | null {
  const contact = record.deal?.primaryContact;
  return record.deal?.company?.name ?? (contact ? `${contact.firstName} ${contact.lastName}`.trim() : null);
}

export function renderQuotePdf(quote: QuotePdfRecord): Uint8Array {
  return renderDocumentPdf({
    title: "Quote",
    number: quote.number,
    workspaceName: quote.workspace.name,
    status: quote.status,
    currency: quote.currency,
    currencyDecimals: quote.currencyDecimals,
    customerName: customerName(quote),
    customerEmail: quote.deal?.primaryContact?.email ?? null,
    issuedLabel: `Created ${quote.createdAt.toISOString().slice(0, 10)}`,
    dueLabel: quote.validUntil ? `Valid until ${quote.validUntil.toISOString().slice(0, 10)}` : null,
    lines: quote.lines,
    subtotalMinor: quote.subtotalMinor,
    discountMinor: quote.discountMinor,
    taxMinor: quote.taxMinor,
    totalMinor: quote.totalMinor,
    notes: quote.notes,
  });
}

export function renderInvoicePdf(invoice: InvoicePdfRecord, creditsMinor = 0): Uint8Array {
  return renderDocumentPdf({
    title: "Invoice",
    number: invoice.number,
    workspaceName: invoice.workspace.name,
    status: invoice.status,
    currency: invoice.currency,
    currencyDecimals: invoice.currencyDecimals,
    customerName: customerName(invoice),
    customerEmail: invoice.deal?.primaryContact?.email ?? null,
    issuedLabel: `Issued ${invoice.issuedAt.toISOString().slice(0, 10)}`,
    dueLabel: invoice.dueAt ? `Due ${invoice.dueAt.toISOString().slice(0, 10)}` : null,
    lines: invoice.lines,
    subtotalMinor: invoice.subtotalMinor,
    discountMinor: invoice.discountMinor,
    taxMinor: invoice.taxMinor,
    totalMinor: invoice.totalMinor,
    creditsMinor,
    amountPaidMinor: invoice.amountPaidMinor,
    outstandingMinor: creditAdjustedOutstanding(
      invoice.totalMinor,
      creditsMinor,
      invoice.amountPaidMinor,
    ),
    notes: invoice.notes,
  });
}
