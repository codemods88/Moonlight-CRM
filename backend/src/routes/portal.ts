import { Hono } from "hono";
import { handleRouteError, jsonError } from "../lib/http";
import { pdfFilename, sendPdf } from "../lib/pdfResponse";
import { renderInvoicePdf, renderQuotePdf } from "../services/commercialPdf";
import { CommercialDocumentError } from "../services/commercialDocuments";
import {
  acceptQuoteByToken,
  invoiceForPortal,
  publicPortalInvoice,
  publicPortalQuote,
  quoteForPortal,
} from "../services/revenue";

const portal = new Hono();

// Public links carry bearer secrets in their path. Never let a browser, cache
// or crawler retain or forward them.
portal.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
});

function portalError(c: Parameters<typeof jsonError>[0], error: unknown) {
  if (error instanceof CommercialDocumentError) {
    return jsonError(c, 404, error.message);
  }
  return handleRouteError(c, error);
}

portal.get("/portal/quotes/:token", async (c) => {
  try {
    const record = await quoteForPortal(c.req.param("token"));
    return c.json({ record: publicPortalQuote(record) });
  } catch (error) {
    return portalError(c, error);
  }
});

portal.post("/portal/quotes/:token/accept", async (c) => {
  try {
    const record = await acceptQuoteByToken(c.req.param("token"));
    return c.json({ record: publicPortalQuote(record) });
  } catch (error) {
    return portalError(c, error);
  }
});

portal.get("/portal/quotes/:token/pdf", async (c) => {
  try {
    const quote = await quoteForPortal(c.req.param("token"));
    return sendPdf(c, renderQuotePdf(quote), pdfFilename("quote", quote.number));
  } catch (error) {
    return portalError(c, error);
  }
});

portal.get("/portal/invoices/:token", async (c) => {
  try {
    const record = await invoiceForPortal(c.req.param("token"));
    return c.json({ record: publicPortalInvoice(record) });
  } catch (error) {
    return portalError(c, error);
  }
});

portal.get("/portal/invoices/:token/pdf", async (c) => {
  try {
    const invoice = await invoiceForPortal(c.req.param("token"));
    return sendPdf(
      c,
      renderInvoicePdf(invoice, invoice.creditsMinor),
      pdfFilename("invoice", invoice.number),
    );
  } catch (error) {
    return portalError(c, error);
  }
});

export default portal;
