import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Check,
  ClipboardCopy,
  CreditCard,
  Download,
  FileText,
  History,
  Plus,
  ReceiptText,
  Send,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Drawer,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  Select,
  TextArea,
  TextInput,
  statusTone,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useAuth } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { formatDate, formatDateTime } from "../../lib/format";

type CustomerDeal = {
  id: string;
  name: string;
  primaryContact?: { firstName: string; lastName: string; email: string } | null;
  company?: { id: string; name: string } | null;
};

type QuoteLine = {
  id?: string;
  description: string;
  quantityMilli: number;
  unitPriceMinor: number;
  discountBasisPoints: number;
  taxRateBasisPoints: number;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  totalMinor?: number;
  sortOrder?: number;
};

type Quote = {
  id: string;
  number: string;
  status: string;
  approvalStatus: string;
  publicToken: string | null;
  currency: string;
  currencyDecimals: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  notes: string | null;
  validUntil: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
  deal?: CustomerDeal | null;
  lines: QuoteLine[];
};

type Invoice = {
  id: string;
  number: string;
  quoteId: string | null;
  publicToken: string | null;
  status: string;
  currency: string;
  currencyDecimals: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  creditsMinor: number;
  outstandingMinor: number;
  notes: string | null;
  issuedAt: string;
  dueAt: string | null;
  paidAt: string | null;
  deal?: CustomerDeal | null;
  quote?: { id: string; number: string } | null;
  lines: QuoteLine[];
};

type Product = {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  unitPriceMinor: number;
  currency: string;
  currencyDecimals: number;
  taxRateBasisPoints: number;
  active: boolean;
};

type InvoicePayment = {
  id: string;
  amountMinor: number;
  currency: string;
  currencyDecimals: number;
  method: string;
  reference: string | null;
  notes: string | null;
  receivedAt: string;
  createdAt: string;
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  bank_transfer: "Bank transfer",
  card: "Card",
  cash: "Cash",
  cheque: "Cheque",
  other: "Other",
};

function paymentMethodLabel(method: string): string {
  return PAYMENT_METHOD_LABELS[method] ?? method.replace(/_/g, " ");
}

type DealLite = { id: string; name: string; company?: { name: string } | null };

type Tab = "quotes" | "invoices" | "products";

function formatMoney(minor: number, currency: string, decimals: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(minor / 10 ** decimals);
}

function inputToMinor(value: string, decimals: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 10 ** decimals) : 0;
}

function inputToMilli(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 1000) : 0;
}

function customerName(record: { deal?: CustomerDeal | null }): string {
  const contact = record.deal?.primaryContact;
  if (contact) return `${contact.firstName} ${contact.lastName}`.trim();
  return record.deal?.company?.name ?? record.deal?.name ?? "No customer";
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "purple" | "outline";

function quoteTone(status: string): Tone {
  if (status === "accepted") return "success";
  if (status === "sent") return "info";
  if (status === "declined") return "danger";
  return "neutral";
}

function approvalTone(status: string): Tone {
  if (status === "approved") return "success";
  if (status === "pending") return "warning";
  if (status === "rejected") return "danger";
  return "outline";
}

function approvalLabel(status: string): string {
  if (status === "approved") return "Approved";
  if (status === "pending") return "Awaiting approval";
  if (status === "rejected") return "Approval rejected";
  return "No approval required";
}

function quoteIsOpen(status: string): boolean {
  return !["accepted", "declined", "expired"].includes(status);
}

function newQuoteNumber(): string {
  return `Q-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${Math.floor(Math.random() * 900 + 100)}`;
}

function emptyLine(): QuoteLine {
  return {
    description: "",
    quantityMilli: 1_000,
    unitPriceMinor: 0,
    discountBasisPoints: 0,
    taxRateBasisPoints: 0,
  };
}

export default function RevenuePage() {
  useTitle("Revenue");
  const navigate = useNavigate();
  const toast = useToast();
  const { user, entitlements } = useAuth();
  const canUseRevenue = entitlements.includes("revenue");
  const [tab, setTab] = useState<Tab>("quotes");
  const [quoteEditor, setQuoteEditor] = useState<Quote | null | undefined>(undefined);
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null);
  const [historyInvoice, setHistoryInvoice] = useState<Invoice | null>(null);
  const [productEditor, setProductEditor] = useState<Product | null | undefined>(undefined);

  const quotes = useApi<{ rows: Quote[] }>(canUseRevenue ? "/quotes" : null);
  const invoices = useApi<{ rows: Invoice[] }>(canUseRevenue ? "/invoices" : null);
  const products = useApi<{ rows: Product[] }>(canUseRevenue ? "/products" : null);

  const allProducts = products.data?.rows ?? [];
  const allQuotes = quotes.data?.rows ?? [];
  const allInvoices = invoices.data?.rows ?? [];

  const reloadAll = () => {
    quotes.reload();
    invoices.reload();
    products.reload();
  };

  const copyPortal = async (kind: "quote" | "invoice", token: string | null) => {
    if (!token) return;
    const url = `${window.location.origin}/portal/${kind}/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Customer portal link copied.");
    } catch {
      toast.error(`Copy failed. The portal link is ${url}`);
    }
  };

  const stop = (event: React.MouseEvent) => event.stopPropagation();

  if (!canUseRevenue) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1 className="page-title">
              <ReceiptText size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Revenue
            </h1>
            <div className="page-subtitle">Products, quotes, invoices, payments and customer portals.</div>
          </div>
        </div>
        <div className="settings-card" style={{ maxWidth: 620 }}>
          <h2 className="section-title">Revenue is available on Growth and Scale</h2>
          <p className="muted" style={{ margin: "8px 0 16px" }}>
            Upgrade this workspace to create product catalogs, send quotes through an approval workflow, invoice
            accepted quotes, record payments and share customer portals.
          </p>
          {user?.role === "super_admin" ? (
            <Button variant="primary" onClick={() => navigate("/settings#plan")}>
              Review workspace plan
            </Button>
          ) : (
            <span className="small muted">Ask a Super Admin to upgrade the workspace plan.</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <ReceiptText size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Revenue
          </h1>
          <div className="page-subtitle">Quote to invoice, with approvals, PDFs, payments and customer links.</div>
        </div>
        <div className="page-actions">
          {tab === "quotes" ? (
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setQuoteEditor(null)}>
              New quote
            </Button>
          ) : null}
          {tab === "products" ? (
            <Button variant="primary" icon={<Plus size={16} />} onClick={() => setProductEditor(null)}>
              New product
            </Button>
          ) : null}
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Revenue">
        {(
          [
            ["quotes", `Quotes ${allQuotes.length ? `(${allQuotes.length})` : ""}`],
            ["invoices", `Invoices ${allInvoices.length ? `(${allInvoices.length})` : ""}`],
            ["products", `Products ${allProducts.length ? `(${allProducts.length})` : ""}`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`tab ${tab === key ? "active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ marginTop: 16 }}>
        {tab === "quotes" ? (
          <div className="index-card">
            {quotes.error ? (
              <ErrorState message={quotes.error} onRetry={quotes.reload} />
            ) : quotes.loading && !quotes.data ? (
              <LoadingState label="Loading quotes" />
            ) : allQuotes.length === 0 ? (
              <div className="empty-state">
                <h3>No quotes yet</h3>
                <p>Create a quote from your catalog, get it approved and send it to the customer.</p>
                <Button variant="primary" onClick={() => setQuoteEditor(null)}>
                  Create the first quote
                </Button>
              </div>
            ) : (
              <div className="table-wrap short">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Quote</th>
                      <th>Customer</th>
                      <th>Status</th>
                      <th>Approval</th>
                      <th>Total</th>
                      <th>Valid until</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {allQuotes.map((quote) => (
                      <tr key={quote.id} onClick={() => setQuoteEditor(quote)}>
                        <td>
                          <span className="cell-strong">{quote.number}</span>
                        </td>
                        <td>{customerName(quote)}</td>
                        <td>
                          <Badge tone={quoteTone(quote.status)}>{quote.status}</Badge>
                        </td>
                        <td>
                          <Badge tone={approvalTone(quote.approvalStatus)}>
                            {approvalLabel(quote.approvalStatus)}
                          </Badge>
                        </td>
                        <td className="mono">
                          {formatMoney(quote.totalMinor, quote.currency, quote.currencyDecimals)}
                        </td>
                        <td className="muted">{quote.validUntil ? formatDate(quote.validUntil) : "—"}</td>
                        <td>
                          <div className="inline" style={{ gap: 2 }} onClick={stop}>
                            <IconButton
                              label={`Download quote ${quote.number} PDF`}
                              onClick={() => void api.download(`/quotes/${quote.id}/pdf`, `${quote.number}.pdf`)}
                            >
                              <Download size={15} />
                            </IconButton>
                            {quote.publicToken ? (
                              <IconButton
                                label={`Copy customer portal link for ${quote.number}`}
                                onClick={() => void copyPortal("quote", quote.publicToken)}
                              >
                                <ClipboardCopy size={15} />
                              </IconButton>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}

        {tab === "invoices" ? (
          <div className="index-card">
            {invoices.error ? (
              <ErrorState message={invoices.error} onRetry={invoices.reload} />
            ) : invoices.loading && !invoices.data ? (
              <LoadingState label="Loading invoices" />
            ) : allInvoices.length === 0 ? (
              <div className="empty-state">
                <h3>No invoices yet</h3>
                <p>Accepted quotes can be converted into invoices here.</p>
              </div>
            ) : (
              <div className="table-wrap short">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Customer</th>
                      <th>Status</th>
                      <th>Total</th>
                      <th>Paid</th>
                      <th>Credits</th>
                      <th>Balance</th>
                      <th>Due</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {allInvoices.map((invoice) => {
                      return (
                        <tr key={invoice.id}>
                          <td>
                            <span className="cell-strong">{invoice.number}</span>
                            {invoice.quote ? <div className="tiny muted">From {invoice.quote.number}</div> : null}
                          </td>
                          <td>{customerName(invoice)}</td>
                          <td>
                            <Badge tone={statusTone(invoice.status)}>{invoice.status}</Badge>
                          </td>
                          <td className="mono">
                            {formatMoney(invoice.totalMinor, invoice.currency, invoice.currencyDecimals)}
                          </td>
                          <td className="mono">
                            {formatMoney(invoice.amountPaidMinor, invoice.currency, invoice.currencyDecimals)}
                          </td>
                          <td className="mono">
                            {formatMoney(invoice.creditsMinor, invoice.currency, invoice.currencyDecimals)}
                          </td>
                          <td className="mono cell-strong">
                            {formatMoney(invoice.outstandingMinor, invoice.currency, invoice.currencyDecimals)}
                          </td>
                          <td className="muted">{invoice.dueAt ? formatDate(invoice.dueAt) : "—"}</td>
                          <td>
                            <div className="inline" style={{ gap: 4 }}>
                              <Button size="sm" variant="outline" onClick={() => setPaymentInvoice(invoice)}>
                                <CreditCard size={14} /> Payment
                              </Button>
                              <IconButton
                                label={`Payment history for ${invoice.number}`}
                                onClick={() => setHistoryInvoice(invoice)}
                              >
                                <History size={15} />
                              </IconButton>
                              <IconButton
                                label={`Download invoice ${invoice.number} PDF`}
                                onClick={() =>
                                  void api.download(`/invoices/${invoice.id}/pdf`, `${invoice.number}.pdf`)
                                }
                              >
                                <Download size={15} />
                              </IconButton>
                              {invoice.publicToken ? (
                                <IconButton
                                  label={`Copy customer portal link for ${invoice.number}`}
                                  onClick={() => void copyPortal("invoice", invoice.publicToken)}
                                >
                                  <ClipboardCopy size={15} />
                                </IconButton>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}

        {tab === "products" ? (
          <div className="index-card">
            {products.error ? (
              <ErrorState message={products.error} onRetry={products.reload} />
            ) : products.loading && !products.data ? (
              <LoadingState label="Loading products" />
            ) : allProducts.length === 0 ? (
              <div className="empty-state">
                <h3>Build your product catalog</h3>
                <p>Add the services and equipment you quote most often.</p>
                <Button variant="primary" onClick={() => setProductEditor(null)}>
                  Add a product
                </Button>
              </div>
            ) : (
              <div className="table-wrap short">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>SKU</th>
                      <th>Unit price</th>
                      <th>Tax</th>
                      <th>Status</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {allProducts.map((product) => (
                      <tr key={product.id} onClick={() => setProductEditor(product)}>
                        <td>
                          <span className="cell-strong">{product.name}</span>
                          {product.description ? <div className="tiny muted">{product.description}</div> : null}
                        </td>
                        <td className="muted">{product.sku ?? "—"}</td>
                        <td className="mono">
                          {formatMoney(product.unitPriceMinor, product.currency, product.currencyDecimals)}
                        </td>
                        <td>{(product.taxRateBasisPoints / 100).toFixed(2)}%</td>
                        <td>
                          <Badge tone={product.active ? "success" : "neutral"}>
                            {product.active ? "Active" : "Inactive"}
                          </Badge>
                        </td>
                        <td>
                          <Button size="sm" variant="ghost" onClick={() => setProductEditor(product)}>
                            Edit
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {quoteEditor !== undefined ? (
        <QuoteEditor
          key={quoteEditor?.id ?? "new"}
          quote={quoteEditor}
          products={allProducts}
          defaultCurrency={user?.workspace?.currency ?? "USD"}
          defaultDecimals={user?.workspace?.currencyDecimals ?? 2}
          isAdmin={user?.role === "admin" || user?.role === "super_admin"}
          onClose={() => setQuoteEditor(undefined)}
          onSaved={() => {
            setQuoteEditor(undefined);
            reloadAll();
          }}
          onInvoiced={() => {
            setQuoteEditor(undefined);
            reloadAll();
            setTab("invoices");
          }}
          onCopyPortal={(token) => void copyPortal("quote", token)}
        />
      ) : null}

      {paymentInvoice ? (
        <PaymentModal
          invoice={paymentInvoice}
          onClose={() => setPaymentInvoice(null)}
          onSaved={() => {
            setPaymentInvoice(null);
            invoices.reload();
          }}
        />
      ) : null}

      {historyInvoice ? (
        <PaymentHistoryModal invoice={historyInvoice} onClose={() => setHistoryInvoice(null)} />
      ) : null}

      {productEditor !== undefined ? (
        <ProductModal
          product={productEditor}
          currency={user?.workspace?.currency ?? "USD"}
          decimals={user?.workspace?.currencyDecimals ?? 2}
          onClose={() => setProductEditor(undefined)}
          onSaved={() => {
            setProductEditor(undefined);
            products.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function QuoteEditor({
  quote,
  products,
  defaultCurrency,
  defaultDecimals,
  isAdmin,
  onClose,
  onSaved,
  onInvoiced,
  onCopyPortal,
}: {
  quote: Quote | null;
  products: Product[];
  defaultCurrency: string;
  defaultDecimals: number;
  isAdmin: boolean;
  onClose: () => void;
  onSaved: () => void;
  onInvoiced: () => void;
  onCopyPortal: (token: string) => void;
}) {
  const toast = useToast();
  const deals = useApi<{ rows: DealLite[] }>("/deals?pageSize=100");
  const [number, setNumber] = useState(quote?.number ?? newQuoteNumber());
  const [dealId, setDealId] = useState(quote?.deal?.id ?? "");
  const [currency, setCurrency] = useState(quote?.currency ?? defaultCurrency);
  const [currencyDecimals, setCurrencyDecimals] = useState(quote?.currencyDecimals ?? defaultDecimals);
  const [validUntil, setValidUntil] = useState(quote?.validUntil?.slice(0, 10) ?? "");
  const [notes, setNotes] = useState(quote?.notes ?? "");
  const [lines, setLines] = useState<QuoteLine[]>(
    quote?.lines?.length ? quote.lines : [emptyLine()],
  );
  const [selectedProduct, setSelectedProduct] = useState(products[0]?.id ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selectedProduct && products[0]) setSelectedProduct(products[0].id);
  }, [products, selectedProduct]);

  const decimals = currencyDecimals;
  const totals = useMemo(() => {
    return lines.reduce(
      (sum, line) => {
        const subtotal = Math.round((line.quantityMilli * line.unitPriceMinor) / 1000);
        const discount = Math.round((subtotal * line.discountBasisPoints) / 10_000);
        const tax = Math.round(((subtotal - discount) * line.taxRateBasisPoints) / 10_000);
        return {
          subtotal: sum.subtotal + subtotal,
          discount: sum.discount + discount,
          tax: sum.tax + tax,
          total: sum.total + subtotal - discount + tax,
        };
      },
      { subtotal: 0, discount: 0, tax: 0, total: 0 },
    );
  }, [lines]);

  const updateLine = (index: number, patch: Partial<QuoteLine>) => {
    setLines((current) => current.map((line, itemIndex) => (itemIndex === index ? { ...line, ...patch } : line)));
  };

  const addProduct = () => {
    const product = products.find((item) => item.id === selectedProduct);
    if (!product) return;
    if (product.currency !== currency || product.currencyDecimals !== currencyDecimals) {
      toast.error(
        `This product uses ${product.currency} with ${product.currencyDecimals} decimals. Match the quote currency and decimals first.`,
      );
      return;
    }
    const nextLine: QuoteLine = {
      description: product.name,
      quantityMilli: 1_000,
      unitPriceMinor: product.unitPriceMinor,
      discountBasisPoints: 0,
      taxRateBasisPoints: product.taxRateBasisPoints,
    };
    setLines((current) =>
      current.length === 1 && !current[0]?.description.trim() ? [nextLine] : [...current, nextLine],
    );
  };

  const save = async () => {
    if (!number.trim()) return toast.error("Quote number is required.");
    if (!lines.length || lines.some((line) => !line.description.trim())) {
      return toast.error("Every line needs a description.");
    }
    setBusy(true);
    try {
      const payload = {
        number: number.trim(),
        dealId: dealId || null,
        currency,
        currencyDecimals,
        validUntil: validUntil ? new Date(`${validUntil}T00:00:00.000Z`).toISOString() : null,
        notes: notes.trim() || null,
        lines: lines.map((line, index) => ({
          description: line.description.trim(),
          quantityMilli: line.quantityMilli,
          unitPriceMinor: line.unitPriceMinor,
          discountBasisPoints: line.discountBasisPoints,
          taxRateBasisPoints: line.taxRateBasisPoints,
          sortOrder: index,
        })),
      };
      if (quote) {
        await api.patch(`/quotes/${quote.id}`, payload);
        toast.success("Quote saved.");
      } else {
        await api.post("/quotes", payload);
        toast.success("Quote created.");
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the quote.");
    } finally {
      setBusy(false);
    }
  };

  const workflow = async (action: string, body: unknown, success: string) => {
    if (!quote) return;
    setBusy(true);
    try {
      await api.post(`/quotes/${quote.id}/${action}`, body);
      toast.success(success);
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That quote action failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      open
      wide
      title={quote ? `Quote ${quote.number}` : "New quote"}
      subtitle={
        quote ? `${approvalLabel(quote.approvalStatus)} · ${quote.status}` : "Build a quote from your catalog"
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            {quote ? "Save quote" : "Create quote"}
          </Button>
        </>
      }
    >
      <div className="form-stack">
          <div className="detail-grid">
            <Field label="Quote number" required>
              <TextInput value={number} onChange={(event) => setNumber(event.target.value)} />
            </Field>
            <Field label="Deal">
              <Select value={dealId} onChange={(event) => setDealId(event.target.value)}>
                <option value="">No linked deal</option>
                {(deals.data?.rows ?? []).map((deal) => (
                  <option key={deal.id} value={deal.id}>
                    {deal.name}
                    {deal.company ? ` · ${deal.company.name}` : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Currency">
              <TextInput
                value={currency}
                maxLength={3}
                onChange={(event) => setCurrency(event.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Currency decimals">
              <Select
                value={String(currencyDecimals)}
                onChange={(event) => setCurrencyDecimals(Number(event.target.value))}
              >
                {[0, 2, 3].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Valid until">
              <TextInput type="date" value={validUntil} onChange={(event) => setValidUntil(event.target.value)} />
            </Field>
          </div>

          <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
            <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
              <Select
                value={selectedProduct}
                onChange={(event) => setSelectedProduct(event.target.value)}
                aria-label="Catalog product"
                style={{ minWidth: 220 }}
              >
                {products.length === 0 ? <option value="">No catalog products</option> : null}
                {products.filter((product) => product.active).map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} · {formatMoney(product.unitPriceMinor, product.currency, product.currencyDecimals)}
                  </option>
                ))}
              </Select>
              <Button variant="outline" size="sm" icon={<Plus size={14} />} onClick={addProduct} disabled={!products.length}>
                Add product
              </Button>
              <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setLines((current) => [...current, emptyLine()])}>
                Add custom line
              </Button>
            </div>
          </div>

          <div className="revenue-lines">
            <div className="revenue-line revenue-line-head">
              <span>Description</span>
              <span>Qty</span>
              <span>Unit price</span>
              <span>Disc %</span>
              <span>Tax %</span>
              <span>Line total</span>
              <span />
            </div>
            {lines.map((line, index) => {
              const subtotal = Math.round((line.quantityMilli * line.unitPriceMinor) / 1000);
              const discount = Math.round((subtotal * line.discountBasisPoints) / 10_000);
              const tax = Math.round(((subtotal - discount) * line.taxRateBasisPoints) / 10_000);
              return (
                <div className="revenue-line" key={index}>
                  <TextInput
                    value={line.description}
                    placeholder="Description"
                    aria-label={`Line ${index + 1} description`}
                    onChange={(event) => updateLine(index, { description: event.target.value })}
                  />
                  <TextInput
                    type="number"
                    step="0.001"
                    value={line.quantityMilli / 1000}
                    aria-label={`Line ${index + 1} quantity`}
                    onChange={(event) => updateLine(index, { quantityMilli: inputToMilli(event.target.value) })}
                  />
                  <TextInput
                    type="number"
                    step={10 ** -decimals}
                    value={line.unitPriceMinor / 10 ** decimals}
                    aria-label={`Line ${index + 1} unit price`}
                    onChange={(event) =>
                      updateLine(index, { unitPriceMinor: inputToMinor(event.target.value, decimals) })
                    }
                  />
                  <TextInput
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={line.discountBasisPoints / 100}
                    aria-label={`Line ${index + 1} discount percent`}
                    onChange={(event) =>
                      updateLine(index, {
                        discountBasisPoints: Math.max(0, Math.min(10_000, Math.round(Number(event.target.value || 0) * 100))),
                      })
                    }
                  />
                  <TextInput
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={line.taxRateBasisPoints / 100}
                    aria-label={`Line ${index + 1} tax percent`}
                    onChange={(event) =>
                      updateLine(index, {
                        taxRateBasisPoints: Math.max(0, Math.min(10_000, Math.round(Number(event.target.value || 0) * 100))),
                      })
                    }
                  />
                  <span className="mono revenue-line-total">
                    {formatMoney(subtotal - discount + tax, currency, decimals)}
                  </span>
                  <IconButton
                    label={`Remove line ${index + 1}`}
                    onClick={() => setLines((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                    disabled={lines.length === 1}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              );
            })}
          </div>

          <div className="revenue-totals">
            <div>
              <span>Subtotal</span>
              <strong>{formatMoney(totals.subtotal, currency, decimals)}</strong>
            </div>
            <div>
              <span>Discount</span>
              <strong>{formatMoney(-totals.discount, currency, decimals)}</strong>
            </div>
            <div>
              <span>Tax</span>
              <strong>{formatMoney(totals.tax, currency, decimals)}</strong>
            </div>
            <div className="revenue-grand-total">
              <span>Total</span>
              <strong>{formatMoney(totals.total, currency, decimals)}</strong>
            </div>
          </div>

          <Field label="Notes">
            <TextArea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} />
          </Field>

          {quote ? (
            <div className="revenue-workflow">
              <div className="row-between">
                <span className="section-title">Quote workflow</span>
                <div className="inline" style={{ gap: 6, flexWrap: "wrap" }}>
                  <Badge tone={quoteTone(quote.status)}>{quote.status}</Badge>
                  <Badge tone={approvalTone(quote.approvalStatus)}>
                    {approvalLabel(quote.approvalStatus)}
                  </Badge>
                </div>
              </div>
              <div className="inline" style={{ gap: 6, flexWrap: "wrap" }}>
                {["not_required", "rejected"].includes(quote.approvalStatus) && quote.status === "draft" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Check size={14} />}
                    disabled={busy}
                    onClick={() => void workflow("submit-approval", {}, "Quote sent for approval.")}
                  >
                    Request approval
                  </Button>
                ) : null}
                {quote.approvalStatus === "pending" && isAdmin ? (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Check size={14} />}
                      disabled={busy}
                      onClick={() => void workflow("approval", { decision: "approve" }, "Quote approved.")}
                    >
                      Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void workflow("approval", { decision: "reject" }, "Quote rejected.")}
                    >
                      Reject
                    </Button>
                  </>
                ) : null}
                {quoteIsOpen(quote.status) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Send size={14} />}
                    disabled={busy || (quote.totalMinor > 0 && quote.approvalStatus !== "approved")}
                    onClick={() => void workflow("send", {}, "Quote sent to the customer portal.")}
                  >
                    Send quote
                  </Button>
                ) : null}
                {quote.status === "accepted" ? (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<FileText size={14} />}
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.post(`/quotes/${quote.id}/convert`, {});
                        toast.success("Invoice created from the accepted quote.");
                        onInvoiced();
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : "Could not create the invoice.");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Convert to invoice
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Download size={14} />}
                  onClick={() => void api.download(`/quotes/${quote.id}/pdf`, `${quote.number}.pdf`)}
                >
                  PDF
                </Button>
                {quote.publicToken ? (
                  <Button size="sm" variant="ghost" icon={<ClipboardCopy size={14} />} onClick={() => onCopyPortal(quote.publicToken!)}>
                    Copy portal link
                  </Button>
                ) : null}
              </div>
              {quote.approvalStatus === "pending" && !isAdmin ? (
                <p className="small muted">An administrator must approve this quote before it can be sent.</p>
              ) : null}
            </div>
          ) : null}
      </div>
    </Drawer>
  );
}

function PaymentHistoryModal({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const history = useApi<{ rows: InvoicePayment[] }>(`/invoices/${invoice.id}/payments`);
  const rows = history.data?.rows ?? [];
  const totalMinor = rows.reduce((sum, payment) => sum + payment.amountMinor, 0);

  return (
    <Modal
      open
      size="lg"
      title={`Payment history · ${invoice.number}`}
      subtitle={
        rows.length
          ? `${rows.length} ${rows.length === 1 ? "receipt" : "receipts"} · ${formatMoney(
              totalMinor,
              invoice.currency,
              invoice.currencyDecimals,
            )} received`
          : "No receipts recorded yet."
      }
      onClose={onClose}
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      {history.error ? (
        <ErrorState message={history.error} onRetry={history.reload} />
      ) : history.loading && !history.data ? (
        <LoadingState label="Loading payment history" />
      ) : rows.length === 0 ? (
        <div className="empty-state">
          <h3>No payments recorded</h3>
          <p>Receipts recorded against this invoice will appear here.</p>
        </div>
      ) : (
        <div className="table-wrap short">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Method</th>
                <th>Reference</th>
                <th>Notes</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((payment) => (
                <tr key={payment.id}>
                  <td className="muted">{formatDateTime(payment.receivedAt)}</td>
                  <td>{paymentMethodLabel(payment.method)}</td>
                  <td className="muted">{payment.reference ?? "—"}</td>
                  <td className="muted">{payment.notes ?? "—"}</td>
                  <td className="mono cell-strong">
                    {formatMoney(payment.amountMinor, payment.currency, payment.currencyDecimals)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function PaymentModal({
  invoice,
  onClose,
  onSaved,
}: {
  invoice: Invoice;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const outstanding = Math.max(0, invoice.outstandingMinor);
  const [amount, setAmount] = useState((outstanding / 10 ** invoice.currencyDecimals).toFixed(invoice.currencyDecimals));
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/invoices/${invoice.id}/payments`, {
        amountMinor: inputToMinor(amount, invoice.currencyDecimals),
        method,
        reference: reference.trim() || null,
      });
      toast.success("Payment recorded.");
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the payment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`Record payment · ${invoice.number}`}
      subtitle={`Balance ${formatMoney(outstanding, invoice.currency, invoice.currencyDecimals)}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="form-stack">
        <Field label="Amount" required hint={`Currency ${invoice.currency}`}>
          <TextInput type="number" min="0" step={10 ** -invoice.currencyDecimals} value={amount} onChange={(event) => setAmount(event.target.value)} />
        </Field>
        <Field label="Method">
          <Select value={method} onChange={(event) => setMethod(event.target.value)}>
            {Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reference">
          <TextInput value={reference} onChange={(event) => setReference(event.target.value)} placeholder="Bank reference or receipt number" />
        </Field>
      </div>
    </Modal>
  );
}

function ProductModal({
  product,
  currency,
  decimals,
  onClose,
  onSaved,
}: {
  product: Product | null;
  currency: string;
  decimals: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(product?.name ?? "");
  const [sku, setSku] = useState(product?.sku ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [price, setPrice] = useState(
    product ? (product.unitPriceMinor / 10 ** product.currencyDecimals).toFixed(product.currencyDecimals) : "0.00",
  );
  const [tax, setTax] = useState(String((product?.taxRateBasisPoints ?? 0) / 100));
  const [active, setActive] = useState(product?.active ?? true);
  const [busy, setBusy] = useState(false);
  const productCurrency = product?.currency ?? currency;
  const productDecimals = product?.currencyDecimals ?? decimals;

  const save = async () => {
    if (!name.trim()) return toast.error("Product name is required.");
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        sku: sku.trim() || null,
        description: description.trim() || null,
        unitPriceMinor: inputToMinor(price, productDecimals),
        currency: productCurrency,
        currencyDecimals: productDecimals,
        taxRateBasisPoints: Math.max(0, Math.min(10_000, Math.round(Number(tax || 0) * 100))),
        active,
      };
      if (product) await api.patch(`/products/${product.id}`, payload);
      else await api.post("/products", payload);
      toast.success(product ? "Product updated." : "Product created.");
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the product.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={product ? `Edit ${product.name}` : "New product"}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            Save product
          </Button>
        </>
      }
    >
      <div className="form-stack">
        <Field label="Name" required>
          <TextInput value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="detail-grid">
          <Field label="SKU">
            <TextInput value={sku} onChange={(event) => setSku(event.target.value)} />
          </Field>
          <Field label="Unit price" required hint={`${productCurrency} · ${productDecimals} decimals`}>
            <TextInput type="number" min="0" step={10 ** -productDecimals} value={price} onChange={(event) => setPrice(event.target.value)} />
          </Field>
          <Field label="Tax rate %">
            <TextInput type="number" min="0" max="100" step="0.01" value={tax} onChange={(event) => setTax(event.target.value)} />
          </Field>
          <Field label="Status">
            <Select value={active ? "active" : "inactive"} onChange={(event) => setActive(event.target.value === "active")}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </Field>
        </div>
        <Field label="Description">
          <TextArea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} />
        </Field>
      </div>
    </Modal>
  );
}
