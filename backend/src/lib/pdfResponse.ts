import type { Context } from "hono";

export function pdfFilename(kind: "quote" | "invoice", number: string): string {
  return `${kind}-${number.replace(/[^A-Za-z0-9._-]/g, "-")}.pdf`;
}

export function sendPdf(c: Context, pdf: Uint8Array, filename: string) {
  c.header("Content-Type", "application/pdf");
  c.header("Content-Disposition", `attachment; filename="${filename}"`);
  c.header("Cache-Control", "private, no-store");
  // Hono accepts Uint8Array at runtime; the backend tsconfig does not include DOM's BodyInit name.
  return c.body(pdf as unknown as string);
}
