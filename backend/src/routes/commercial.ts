import { Hono } from "hono";
import { prisma, prismaUnscoped } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireWorkspace } from "../lib/http";
import { boolValue, dateValue, enumValue, intValue, optionalDate, optionalString, requiredString } from "../lib/validate";
import { MoneyError } from "../lib/money";
import { pdfFilename, sendPdf } from "../lib/pdfResponse";
import { entitlementGuard } from "../services/entitlements";
import { invoicePdfInclude, quotePdfInclude, renderInvoicePdf, renderQuotePdf } from "../services/commercialPdf";
import { createProduct, deleteProduct, ProductError, updateProduct, type ProductInput } from "../services/products";
import {
  convertQuoteToInvoice,
  decideQuoteApproval,
  invoiceCustomerInclude,
  newPortalToken,
  PAYMENT_METHODS,
  quoteCustomerInclude,
  recordInvoicePayment,
  sendQuote,
  submitQuoteApproval,
} from "../services/revenue";
import {
  CommercialDocumentError,
  createInvoiceDocument,
  createQuoteDocument,
  creditAdjustedOutstanding,
  invoiceActiveCreditsMinor,
  updateInvoiceDocument,
  updateQuoteDocument,
  type CommercialLineInput,
  type UpdateInvoiceInput,
  type UpdateQuoteInput,
} from "../services/commercialDocuments";
import { audit } from "../services/recordWrite";

const commercial = new Hono();

// Revenue is a paid add-on. Guard only this router's paths: a mounted "*"
// middleware would also intercept unrelated root-level API routes.
for (const path of ["/products", "/products/*", "/quotes", "/quotes/*", "/invoices", "/invoices/*"]) {
  commercial.use(path, entitlementGuard("revenue"));
}

const QUOTE_STATUSES = ["draft", "sent", "accepted", "declined", "expired"] as const;
const INVOICE_STATUSES = ["draft", "sent", "paid", "void", "overdue"] as const;

type Body = Record<string, unknown>;

function commercialError(c: Parameters<typeof jsonError>[0], error: unknown) {
  if (
    error instanceof MoneyError ||
    error instanceof CommercialDocumentError ||
    error instanceof ProductError
  ) {
    return jsonError(c, 400, error.message);
  }
  return handleRouteError(c, error);
}

function productInput(workspaceId: string, body: Body): ProductInput {
  return {
    workspaceId,
    name: requiredString(body.name, "Product name", 160),
    sku: optionalString(body.sku, "SKU", 80),
    description: optionalString(body.description, "Description", 2000),
    unitPriceMinor: intValue(body.unitPriceMinor, "Unit price", 0, Number.MAX_SAFE_INTEGER),
    currency: currencyValue(body.currency),
    currencyDecimals:
      body.currencyDecimals === undefined
        ? 2
        : intValue(body.currencyDecimals, "Currency decimals", 0, 3),
    taxRateBasisPoints:
      body.taxRateBasisPoints === undefined
        ? 0
        : intValue(body.taxRateBasisPoints, "Tax rate", 0, 10_000),
    active: body.active === undefined ? true : boolValue(body.active, Boolean(body.active)),
  };
}

function requireApprover(role: string): void {
  if (role !== "admin" && role !== "super_admin") {
    throw new HttpError(403, "Only an administrator can approve or reject a quote.");
  }
}

function currencyValue(value: unknown): string {
  const currency = requiredString(value, "Currency", 3);
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new HttpError(400, "Currency must be a three-letter uppercase code.");
  }
  return currency;
}

function referenceValue(body: Body, field: string, label: string): string | null | undefined {
  if (!(field in body)) return undefined;
  if (body[field] === null || body[field] === "") return null;
  return requiredString(body[field], label, 80);
}

function linesValue(value: unknown): CommercialLineInput[] {
  if (!Array.isArray(value)) throw new HttpError(400, "Lines must be a list.");
  if (!value.length) throw new HttpError(400, "Add at least one line.");
  if (value.length > 200) throw new HttpError(400, "Add 200 lines or fewer.");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new HttpError(400, `Line ${index + 1} must be an object.`);
    }
    const line = entry as Body;
    return {
      description: requiredString(line.description, `Line ${index + 1} description`, 500),
      quantityMilli: intValue(
        line.quantityMilli,
        `Line ${index + 1} quantity`,
        Number.MIN_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER,
      ),
      unitPriceMinor: intValue(
        line.unitPriceMinor,
        `Line ${index + 1} unit price`,
        Number.MIN_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER,
      ),
      discountBasisPoints:
        line.discountBasisPoints === undefined
          ? 0
          : intValue(line.discountBasisPoints, `Line ${index + 1} discount`, 0, 10_000),
      taxRateBasisPoints:
        line.taxRateBasisPoints === undefined
          ? 0
          : intValue(line.taxRateBasisPoints, `Line ${index + 1} tax rate`, 0, 10_000),
      sortOrder:
        line.sortOrder === undefined
          ? index
          : intValue(line.sortOrder, `Line ${index + 1} order`, 0, 1_000_000),
    };
  });
}

function updateQuoteInput(workspaceId: string, body: Body): UpdateQuoteInput {
  const input: UpdateQuoteInput = { workspaceId };
  if (body.number !== undefined) input.number = requiredString(body.number, "Quote number", 80);
  if (body.currency !== undefined) input.currency = currencyValue(body.currency);
  if (body.currencyDecimals !== undefined) {
    input.currencyDecimals = intValue(body.currencyDecimals, "Currency decimals", 0, 3);
  }
  if (body.status !== undefined) input.status = enumValue(body.status, QUOTE_STATUSES, "Status");
  if (body.notes !== undefined) input.notes = optionalString(body.notes, "Notes", 4000);
  if (body.validUntil !== undefined) input.validUntil = optionalDate(body.validUntil, "Valid until");
  if ("dealId" in body) input.dealId = referenceValue(body, "dealId", "Deal") ?? null;
  if (body.lines !== undefined) input.lines = linesValue(body.lines);
  return input;
}

function updateInvoiceInput(workspaceId: string, body: Body): UpdateInvoiceInput {
  const input: UpdateInvoiceInput = { workspaceId };
  if (body.number !== undefined) input.number = requiredString(body.number, "Invoice number", 80);
  if (body.currency !== undefined) input.currency = currencyValue(body.currency);
  if (body.currencyDecimals !== undefined) {
    input.currencyDecimals = intValue(body.currencyDecimals, "Currency decimals", 0, 3);
  }
  if (body.status !== undefined) input.status = enumValue(body.status, INVOICE_STATUSES, "Status");
  if (body.notes !== undefined) input.notes = optionalString(body.notes, "Notes", 4000);
  if (body.issuedAt !== undefined) input.issuedAt = dateValue(body.issuedAt, "Issued at");
  if (body.dueAt !== undefined) input.dueAt = optionalDate(body.dueAt, "Due at");
  if (body.paidAt !== undefined) input.paidAt = optionalDate(body.paidAt, "Paid at");
  if (body.amountPaidMinor !== undefined) {
    input.amountPaidMinor = intValue(
      body.amountPaidMinor,
      "Amount paid",
      0,
      Number.MAX_SAFE_INTEGER,
    );
  }
  if ("dealId" in body) input.dealId = referenceValue(body, "dealId", "Deal") ?? null;
  if ("quoteId" in body) input.quoteId = referenceValue(body, "quoteId", "Quote") ?? null;
  if (body.lines !== undefined) input.lines = linesValue(body.lines);
  return input;
}

commercial.get("/products", async (c) => {
  try {
    await requireWorkspace(c);
    const q = c.req.query("q")?.trim();
    const rows = await prisma.product.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q } },
              { sku: { contains: q } },
              { description: { contains: q } },
            ],
          }
        : undefined,
      orderBy: [{ active: "desc" }, { name: "asc" }],
      take: 500,
    });
    return c.json({ rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.post("/products", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const product = await createProduct(productInput(workspaceId, body));
    await audit(user.id, "product.created", "product", product.id, `Created product ${product.name}`);
    return c.json({ record: product }, 201);
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.patch("/products/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const product = await updateProduct(c.req.param("id"), productInput(workspaceId, body));
    await audit(user.id, "product.updated", "product", product.id, `Updated product ${product.name}`);
    return c.json({ record: product });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.delete("/products/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    await deleteProduct(c.req.param("id"), workspaceId);
    await audit(user.id, "product.deleted", "product", c.req.param("id"), "Deleted a product");
    return c.json({ ok: true });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.get("/quotes", async (c) => {
  try {
    await requireWorkspace(c);
    const rows = await prisma.quote.findMany({
      include: quoteCustomerInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
    });
    return c.json({ rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.post("/quotes", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const created = await createQuoteDocument({
      workspaceId,
      dealId: referenceValue(body, "dealId", "Deal") ?? null,
      number: requiredString(body.number, "Quote number", 80),
      currency: currencyValue(body.currency),
      currencyDecimals:
        body.currencyDecimals === undefined
          ? 2
          : intValue(body.currencyDecimals, "Currency decimals", 0, 3),
      status:
        body.status === undefined ? "draft" : enumValue(body.status, QUOTE_STATUSES, "Status"),
      notes: optionalString(body.notes, "Notes", 4000),
      validUntil: optionalDate(body.validUntil, "Valid until"),
      lines: linesValue(body.lines),
    });
    await audit(user.id, "quote.created", "quote", created.id, `Created quote ${created.number}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.get("/quotes/:id", async (c) => {
  try {
    await requireWorkspace(c);
    const record = await prisma.quote.findFirst({
      where: { id: c.req.param("id") },
      include: quoteCustomerInclude,
    });
    if (!record) return jsonError(c, 404, "That quote could not be found.");
    return c.json({ record });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.patch("/quotes/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const existing = await prisma.quote.findFirst({
      where: { id: c.req.param("id") },
      select: { id: true, number: true },
    });
    if (!existing) return jsonError(c, 404, "That quote could not be found.");
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const record = await updateQuoteDocument(existing.id, updateQuoteInput(workspaceId, body));
    await audit(user.id, "quote.updated", "quote", record.id, `Updated quote ${record.number}`);
    return c.json({ record });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.post("/quotes/:id/submit-approval", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const record = await submitQuoteApproval(c.req.param("id"), workspaceId);
    await audit(user.id, "quote.approval_requested", "quote", record.id, `Requested approval for quote ${record.number}`);
    return c.json({ record });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.post("/quotes/:id/approval", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    requireApprover(user.role);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const decision = enumValue(body.decision, ["approve", "reject"] as const, "Decision");
    const record = await decideQuoteApproval({ quoteId: c.req.param("id"), workspaceId, decision, userId: user.id });
    await audit(
      user.id,
      decision === "approve" ? "quote.approved" : "quote.rejected",
      "quote",
      record.id,
      `${decision === "approve" ? "Approved" : "Rejected"} quote ${record.number}`,
    );
    return c.json({ record });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.post("/quotes/:id/send", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const record = await sendQuote(c.req.param("id"), workspaceId);
    await audit(user.id, "quote.sent", "quote", record.id, `Sent quote ${record.number} to its portal`);
    return c.json({ record });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.post("/quotes/:id/convert", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const quote = await prisma.quote.findFirst({
      where: { id: c.req.param("id"), workspaceId },
      select: { id: true, number: true },
    });
    if (!quote) return jsonError(c, 404, "That quote could not be found.");
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const number =
      body.number === undefined || body.number === ""
        ? `INV-${quote.number}`
        : requiredString(body.number, "Invoice number", 80);
    const created = await convertQuoteToInvoice({
      quoteId: quote.id,
      workspaceId,
      number,
      dueAt: optionalDate(body.dueAt, "Due at"),
    });
    await audit(
      user.id,
      "quote.invoiced",
      "invoice",
      created.id,
      `Converted quote ${quote.number} to invoice ${created.number}`,
    );
    const record = await prisma.invoice.findUnique({ where: { id: created.id }, include: invoiceCustomerInclude });
    return c.json({ record }, 201);
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.get("/quotes/:id/pdf", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const quote = await prisma.quote.findFirst({
      where: { id: c.req.param("id"), workspaceId },
      include: quotePdfInclude,
    });
    if (!quote) return jsonError(c, 404, "That quote could not be found.");
    return sendPdf(c, renderQuotePdf(quote), pdfFilename("quote", quote.number));
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.get("/invoices/:id/payments", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const invoice = await prisma.invoice.findFirst({
      where: { id: c.req.param("id"), workspaceId },
      select: { id: true },
    });
    if (!invoice) return jsonError(c, 404, "That invoice could not be found.");
    const rows = await prismaUnscoped.payment.findMany({
      where: { invoiceId: invoice.id, workspaceId },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        amountMinor: true,
        currency: true,
        currencyDecimals: true,
        method: true,
        reference: true,
        notes: true,
        receivedAt: true,
        createdAt: true,
      },
    });
    return c.json({ rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.post("/invoices/:id/payments", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const result = await recordInvoicePayment({
      workspaceId,
      invoiceId: c.req.param("id"),
      amountMinor: intValue(body.amountMinor, "Payment amount", 1, Number.MAX_SAFE_INTEGER),
      method: enumValue(body.method ?? "bank_transfer", PAYMENT_METHODS, "Payment method"),
      reference: optionalString(body.reference, "Reference", 200),
      notes: optionalString(body.notes, "Notes", 1000),
      receivedAt: body.receivedAt === undefined ? undefined : dateValue(body.receivedAt, "Received at"),
      createdById: user.id,
    });
    await audit(
      user.id,
      "invoice.payment_recorded",
      "invoice",
      result.invoice.id,
      `Recorded a payment on invoice ${result.invoice.number}`,
      { paymentId: result.payment.id, amountMinor: result.payment.amountMinor },
    );
    return c.json({ payment: result.payment, record: result.invoice }, 201);
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.get("/invoices/:id/pdf", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const invoice = await prisma.invoice.findFirst({
      where: { id: c.req.param("id"), workspaceId },
      include: invoicePdfInclude,
    });
    if (!invoice) return jsonError(c, 404, "That invoice could not be found.");
    const creditsMinor = await invoiceActiveCreditsMinor(invoice.id, workspaceId);
    return sendPdf(
      c,
      renderInvoicePdf(invoice, creditsMinor),
      pdfFilename("invoice", invoice.number),
    );
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.delete("/quotes/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.quote.findFirst({
      where: { id: c.req.param("id") },
      select: { id: true, number: true },
    });
    if (!existing) return jsonError(c, 404, "That quote could not be found.");
    await prisma.quote.delete({ where: { id: existing.id } });
    await audit(user.id, "quote.deleted", "quote", existing.id, `Deleted quote ${existing.number}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.get("/invoices", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const rows = await prisma.invoice.findMany({
      include: invoiceCustomerInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
    });
    const invoiceIds = rows.map((invoice) => invoice.id);
    const creditGroups = invoiceIds.length
      ? await prismaUnscoped.creditNote.groupBy({
          by: ["invoiceId"],
          where: { workspaceId, invoiceId: { in: invoiceIds }, status: { not: "void" } },
          _sum: { totalMinor: true },
        })
      : [];
    const creditsByInvoice = new Map(
      creditGroups.map((group) => [group.invoiceId, group._sum.totalMinor ?? 0]),
    );
    return c.json({
      rows: rows.map((invoice) => {
        const creditsMinor = creditsByInvoice.get(invoice.id) ?? 0;
        return {
          ...invoice,
          creditsMinor,
          outstandingMinor: creditAdjustedOutstanding(
            invoice.totalMinor,
            creditsMinor,
            invoice.amountPaidMinor,
          ),
        };
      }),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.post("/invoices", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const created = await createInvoiceDocument({
      workspaceId,
      dealId: referenceValue(body, "dealId", "Deal") ?? null,
      quoteId: referenceValue(body, "quoteId", "Quote") ?? null,
      number: requiredString(body.number, "Invoice number", 80),
      currency: currencyValue(body.currency),
      currencyDecimals:
        body.currencyDecimals === undefined
          ? 2
          : intValue(body.currencyDecimals, "Currency decimals", 0, 3),
      status:
        body.status === undefined ? "draft" : enumValue(body.status, INVOICE_STATUSES, "Status"),
      notes: optionalString(body.notes, "Notes", 4000),
      issuedAt:
        body.issuedAt === undefined ? undefined : dateValue(body.issuedAt, "Issued at"),
      dueAt: optionalDate(body.dueAt, "Due at"),
      amountPaidMinor:
        body.amountPaidMinor === undefined
          ? 0
          : intValue(body.amountPaidMinor, "Amount paid", 0, Number.MAX_SAFE_INTEGER),
      publicToken: newPortalToken(),
      lines: linesValue(body.lines),
    });
    await audit(user.id, "invoice.created", "invoice", created.id, `Created invoice ${created.number}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.get("/invoices/:id", async (c) => {
  try {
    await requireWorkspace(c);
    const record = await prisma.invoice.findFirst({
      where: { id: c.req.param("id") },
      include: invoiceCustomerInclude,
    });
    if (!record) return jsonError(c, 404, "That invoice could not be found.");
    return c.json({ record });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercial.patch("/invoices/:id", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const existing = await prisma.invoice.findFirst({
      where: { id: c.req.param("id") },
      select: { id: true, number: true },
    });
    if (!existing) return jsonError(c, 404, "That invoice could not be found.");
    const body = (await c.req.json().catch(() => ({}))) as Body;
    const record = await updateInvoiceDocument(existing.id, updateInvoiceInput(workspaceId, body));
    await audit(user.id, "invoice.updated", "invoice", record.id, `Updated invoice ${record.number}`);
    return c.json({ record });
  } catch (error) {
    return commercialError(c, error);
  }
});

commercial.delete("/invoices/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.invoice.findFirst({
      where: { id: c.req.param("id") },
      select: { id: true, number: true },
    });
    if (!existing) return jsonError(c, 404, "That invoice could not be found.");
    await prisma.invoice.delete({ where: { id: existing.id } });
    await audit(user.id, "invoice.deleted", "invoice", existing.id, `Deleted invoice ${existing.number}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default commercial;
