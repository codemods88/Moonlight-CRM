import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireWorkspace } from "../lib/http";
import { dateValue, enumValue, intValue, optionalDate, optionalString, requiredString } from "../lib/validate";
import { MoneyError } from "../lib/money";
import {
  CommercialDocumentError,
  createInvoiceDocument,
  createQuoteDocument,
  updateInvoiceDocument,
  updateQuoteDocument,
  type CommercialLineInput,
  type UpdateInvoiceInput,
  type UpdateQuoteInput,
} from "../services/commercialDocuments";
import { audit } from "../services/recordWrite";

const commercial = new Hono();

const QUOTE_STATUSES = ["draft", "sent", "accepted", "declined", "expired"] as const;
const INVOICE_STATUSES = ["draft", "sent", "paid", "void", "overdue"] as const;

type Body = Record<string, unknown>;

function commercialError(c: Parameters<typeof jsonError>[0], error: unknown) {
  if (error instanceof MoneyError || error instanceof CommercialDocumentError) {
    return jsonError(c, 400, error.message);
  }
  return handleRouteError(c, error);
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

commercial.get("/quotes", async (c) => {
  try {
    await requireWorkspace(c);
    const rows = await prisma.quote.findMany({
      include: { lines: { orderBy: { sortOrder: "asc" } } },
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
      include: { lines: { orderBy: { sortOrder: "asc" } } },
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
    await requireWorkspace(c);
    const rows = await prisma.invoice.findMany({
      include: { lines: { orderBy: { sortOrder: "asc" } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
    });
    return c.json({ rows });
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
      include: { lines: { orderBy: { sortOrder: "asc" } } },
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
