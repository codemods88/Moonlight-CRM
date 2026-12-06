/**
 * Minimal, dependency-free PDF writer for commercial documents.
 *
 * This deliberately emits a small text-only PDF with the standard Helvetica
 * fonts. It is not a general HTML-to-PDF engine: values are written as plain
 * WinAnsi-safe strings so invoice PDFs remain portable and auditable.
 */

export type PdfLine = {
  description: string;
  quantityMilli: number;
  unitPriceMinor: number;
  totalMinor: number;
};

export type PdfDocumentInput = {
  title: string;
  number: string;
  workspaceName: string;
  status: string;
  currency: string;
  currencyDecimals: number;
  customerName?: string | null;
  customerEmail?: string | null;
  issuedLabel: string;
  dueLabel?: string | null;
  lines: PdfLine[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  creditsMinor?: number;
  amountPaidMinor?: number;
  outstandingMinor?: number;
  notes?: string | null;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const ROWS_PER_PAGE = 15;

function safeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^\x20-\x7e\n]/g, "?")
    .replace(/\s+/g, " ")
    .trim();
}

function escapePdf(value: string): string {
  return safeText(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function money(minor: number, currency: string, decimals: number): string {
  const divisor = 10 ** decimals;
  const amount = minor / divisor;
  return `${currency} ${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount)}`;
}

function quantity(quantityMilli: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 3,
  }).format(quantityMilli / 1_000);
}

class PageWriter {
  private readonly commands: string[] = [];

  text(x: number, y: number, size: number, value: string, bold = false): void {
    this.commands.push(
      `BT /F${bold ? 2 : 1} ${size} Tf 1 0 0 1 ${x} ${PAGE_HEIGHT - y} Tm (${escapePdf(value)}) Tj ET`,
    );
  }

  rule(x: number, y: number, width: number): void {
    this.commands.push(`0.6 w 0.82 0.84 0.87 RG ${x} ${PAGE_HEIGHT - y} m ${x + width} ${PAGE_HEIGHT - y} l S`);
  }

  line(x1: number, y1: number, x2: number, y2: number): void {
    this.commands.push(`0.6 w 0.82 0.84 0.87 RG ${x1} ${PAGE_HEIGHT - y1} m ${x2} ${PAGE_HEIGHT - y2} l S`);
  }

  finish(): string {
    return this.commands.join("\n");
  }
}

export function renderDocumentPdf(input: PdfDocumentInput): Uint8Array {
  const pages: PageWriter[] = [];
  const page = () => {
    const next = new PageWriter();
    pages.push(next);
    return next;
  };
  const drawHeader = (writer: PageWriter) => {
    writer.text(50, 54, 20, input.workspaceName, true);
    writer.text(50, 80, 10, `${input.title} ${input.number}`);
    writer.text(430, 54, 10, `Status: ${input.status.replace(/_/g, " ")}`);
    writer.text(430, 70, 10, input.issuedLabel);
    if (input.dueLabel) writer.text(430, 84, 10, input.dueLabel);
    writer.rule(50, 100, 495);
    if (input.customerName) writer.text(50, 124, 11, input.customerName, true);
    if (input.customerEmail) writer.text(50, 140, 9, input.customerEmail);
  };
  const drawTableHeader = (writer: PageWriter, top: number) => {
    writer.text(50, top, 9, "Description", true);
    writer.text(350, top, 9, "Qty", true);
    writer.text(400, top, 9, "Unit price", true);
    writer.text(492, top, 9, "Amount", true);
    writer.rule(50, top + 6, 495);
  };

  let writer = page();
  drawHeader(writer);
  let top = 184;
  drawTableHeader(writer, top);
  top += 20;
  let renderedRows = 0;

  for (const line of input.lines) {
    if (renderedRows >= ROWS_PER_PAGE) {
      writer = page();
      drawHeader(writer);
      top = 184;
      drawTableHeader(writer, top);
      top += 20;
      renderedRows = 0;
    }
    const description = safeText(line.description);
    writer.text(50, top, 9, description.length > 56 ? `${description.slice(0, 55)}…` : description);
    writer.text(350, top, 9, quantity(line.quantityMilli));
    writer.text(400, top, 9, money(line.unitPriceMinor, input.currency, input.currencyDecimals));
    writer.text(492, top, 9, money(line.totalMinor, input.currency, input.currencyDecimals));
    top += 22;
    renderedRows += 1;
  }

  top += 10;
  writer.rule(300, top, 245);
  top += 18;
  const totalRow = (label: string, value: string, bold = false) => {
    writer.text(330, top, 9, label, bold);
    writer.text(492, top, bold ? 11 : 9, value, bold);
    top += 17;
  };
  totalRow("Subtotal", money(input.subtotalMinor, input.currency, input.currencyDecimals));
  if (input.discountMinor !== 0) {
    totalRow("Discount", money(-input.discountMinor, input.currency, input.currencyDecimals));
  }
  totalRow("Tax", money(input.taxMinor, input.currency, input.currencyDecimals));
  totalRow("Total", money(input.totalMinor, input.currency, input.currencyDecimals), true);
  if (input.creditsMinor) {
    totalRow("Credits", money(input.creditsMinor, input.currency, input.currencyDecimals));
  }
  if (input.amountPaidMinor !== undefined) {
    totalRow("Paid", money(input.amountPaidMinor, input.currency, input.currencyDecimals));
    totalRow(
      "Balance due",
      money(
        input.outstandingMinor ?? input.totalMinor - input.amountPaidMinor,
        input.currency,
        input.currencyDecimals,
      ),
      true,
    );
  }

  if (input.notes) {
    top += 18;
    writer.text(50, top, 9, "Notes", true);
    const words = safeText(input.notes).split(" ");
    let line = "";
    top += 16;
    for (const word of words) {
      if (`${line} ${word}`.trim().length > 92) {
        writer.text(50, top, 9, line);
        top += 13;
        line = word;
      } else {
        line = `${line} ${word}`.trim();
      }
    }
    if (line) writer.text(50, top, 9, line);
  }

  pages.forEach((current, index) => {
    current.text(50, 812, 8, `Generated by Moonlight CRM · ${input.number}`);
    current.text(510, 812, 8, `${index + 1} / ${pages.length}`);
  });

  // Build PDF objects. Object 1 is the catalog, 2 the page tree, 3/4 fonts.
  const objects: string[] = [];
  const pageObjectIds = pages.map((_, index) => 5 + index * 2);
  const contentObjectIds = pages.map((_, index) => 6 + index * 2);
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
  );
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  pages.forEach((current, index) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjectIds[index]} 0 R >>`,
    );
    const stream = current.finish();
    objects.push(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
