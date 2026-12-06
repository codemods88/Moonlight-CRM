import { expect, test, type Page } from "@playwright/test";

const EMAIL = "dana.whitfield@brightwavesolar.example";
const PASSWORD = "hubspot-demo";

async function login(page: Page) {
  await page.goto("/login");
  await page.locator('.login-card input[type="email"]').fill(EMAIL);
  await page.locator('.login-card input[type="password"]').fill(PASSWORD);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/contacts$/);
}

type QuoteRow = {
  id: string;
  number: string;
  status: string;
  publicToken: string | null;
  totalMinor: number;
};

type InvoiceRow = {
  id: string;
  number: string;
  status: string;
  publicToken: string | null;
  totalMinor: number;
  amountPaidMinor: number;
};

test("quote-to-invoice UI flow with portal acceptance, payment and PDFs", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 1300 });
  await login(page);
  const quoteNumber = `Q-E2E-${Date.now()}`;

  await page.goto("/revenue");
  await expect(page.getByRole("heading", { name: "Revenue", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Products/ })).toBeVisible();

  await page.getByRole("button", { name: "New quote" }).click();
  const editor = page.getByRole("dialog");
  await expect(editor).toContainText("New quote");
  await editor.getByLabel(/Quote number/).fill(quoteNumber);
  await editor.getByLabel("Deal").selectOption({ index: 1 });
  await editor.getByLabel("Catalog product").selectOption({ index: 0 });
  await editor.getByRole("button", { name: "Add product" }).click();
  await expect(editor.getByLabel("Line 1 description")).toHaveValue("Battery storage add-on");
  await editor.getByRole("button", { name: "Create quote" }).click();

  const quoteRow = page.locator("tbody tr").filter({ hasText: quoteNumber });
  await expect(quoteRow).toBeVisible();

  await quoteRow.click();
  await page.getByRole("button", { name: "Request approval" }).click();
  await expect(page.getByText("Quote sent for approval.")).toBeVisible();

  await page.locator("tbody tr").filter({ hasText: quoteNumber }).click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Quote approved.")).toBeVisible();

  await page.locator("tbody tr").filter({ hasText: quoteNumber }).click();
  await page.getByRole("button", { name: "Send quote" }).click();
  await expect(page.getByText("Quote sent to the customer portal.")).toBeVisible();

  const quotesResponse = await page.request.get("/api/quotes");
  expect(quotesResponse.status()).toBe(200);
  const quotes = (await quotesResponse.json()) as { rows: QuoteRow[] };
  const quote = quotes.rows.find((row) => row.number === quoteNumber);
  expect(quote?.publicToken).toBeTruthy();

  const quotePdf = await page.request.get(`/api/quotes/${quote!.id}/pdf`);
  expect(quotePdf.status()).toBe(200);
  expect(quotePdf.headers()["content-type"] ?? "").toContain("application/pdf");
  expect((await quotePdf.text()).startsWith("%PDF-1.4")).toBe(true);

  await page.goto(`/portal/quote/${quote!.publicToken}`);
  await expect(page.getByText(quoteNumber)).toBeVisible();
  await page.getByRole("button", { name: "Accept quote" }).click();
  await expect(page.getByText(/Quote accepted/)).toBeVisible();

  await page.goto("/revenue");
  await page.locator("tbody tr").filter({ hasText: quoteNumber }).click();
  await page.getByRole("button", { name: "Convert to invoice" }).click();
  await expect(page.getByText(/Invoice created from the accepted quote/)).toBeVisible();
  await expect(page.getByRole("tab", { name: /Invoices/ })).toHaveAttribute("aria-selected", "true");

  const invoicesResponse = await page.request.get("/api/invoices");
  expect(invoicesResponse.status()).toBe(200);
  const invoices = (await invoicesResponse.json()) as { rows: InvoiceRow[] };
  const invoice = invoices.rows.find((row) => row.number === `INV-${quoteNumber}`);
  expect(invoice).toBeTruthy();
  expect(invoice!.publicToken).toBeTruthy();

  const invoiceRow = page.locator("tbody tr").filter({ hasText: invoice!.number });
  await expect(invoiceRow).toBeVisible();
  await invoiceRow.getByRole("button", { name: "Payment", exact: true }).click();
  const paymentDialog = page.getByRole("dialog");
  await expect(paymentDialog).toContainText("Record payment");
  const paymentReference = `E2E-PAY-${quoteNumber}`;
  await paymentDialog.getByLabel("Reference").fill(paymentReference);
  await paymentDialog.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByText("Payment recorded.")).toBeVisible();
  const paidInvoiceRow = page.locator("tbody tr").filter({ hasText: invoice!.number });
  await expect(paidInvoiceRow).toContainText("paid");

  await paidInvoiceRow.getByRole("button", { name: `Payment history for ${invoice!.number}` }).click();
  const historyDialog = page.getByRole("dialog");
  await expect(historyDialog).toContainText("Payment history");
  await expect(historyDialog).toContainText("Bank transfer");
  await expect(historyDialog).toContainText(paymentReference);
  await expect(historyDialog).toContainText("$9,500");
  await historyDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(historyDialog).not.toBeVisible();

  const invoicePdf = await page.request.get(`/api/invoices/${invoice!.id}/pdf`);
  expect(invoicePdf.status()).toBe(200);
  expect((await invoicePdf.text()).startsWith("%PDF-1.4")).toBe(true);

  await page.goto(`/portal/invoice/${invoice!.publicToken}`);
  await expect(page.getByText(invoice!.number)).toBeVisible();
  await expect(page.getByText("Balance due", { exact: true }).first()).toBeVisible();
});
