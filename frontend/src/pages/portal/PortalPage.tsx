import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Check, Download, FileText } from "lucide-react";
import { Badge, Button, LoadingState } from "../../components/ui";
import { SprocketLogo } from "../../components/Logo";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useTitle } from "../../lib/hooks";

type PortalLine = {
  description: string;
  quantityMilli: number;
  unitPriceMinor: number;
  totalMinor: number;
};

type PortalRecord = {
  number: string;
  status: string;
  currency: string;
  currencyDecimals: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor?: number;
  creditsMinor?: number;
  outstandingMinor?: number;
  notes: string | null;
  validUntil?: string | null;
  issuedAt?: string;
  dueAt?: string | null;
  lines: PortalLine[];
  workspace: { name: string };
  deal?: {
    name: string;
    primaryContact?: { firstName: string; lastName: string } | null;
    company?: { name: string } | null;
  } | null;
};

function money(minor: number, currency: string, decimals: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(minor / 10 ** decimals);
}

export default function PortalPage() {
  const { kind, token } = useParams<{ kind: string; token: string }>();
  const isInvoice = kind === "invoice";
  useTitle(isInvoice ? "Invoice" : "Quote");
  const [record, setRecord] = useState<PortalRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    if (!token || (kind !== "quote" && kind !== "invoice")) {
      setError("This portal link is invalid.");
      return;
    }
    setError(null);
    api
      .get<{ record: PortalRecord }>(`/portal/${kind}s/${token}`)
      .then((result) => setRecord(result.record))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "This portal link is invalid."));
  }, [kind, token]);

  const accept = async () => {
    if (!token) return;
    setAccepting(true);
    try {
      const result = await api.post<{ record: PortalRecord }>(`/portal/quotes/${token}/accept`, {});
      setRecord(result.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept this quote.");
    } finally {
      setAccepting(false);
    }
  };

  if (error) {
    return (
      <div className="portal-shell">
        <div className="portal-card portal-error">
          <SprocketLogo size={26} />
          <h1>We couldn&apos;t open this document</h1>
          <p>{error}</p>
          <p className="small muted">Ask the sender for a new quote or invoice link.</p>
        </div>
      </div>
    );
  }

  if (!record) {
    return (
      <div className="portal-shell">
        <LoadingState label="Opening your document" />
      </div>
    );
  }

  const contact = record.deal?.primaryContact;
  const recipient = contact
    ? `${contact.firstName} ${contact.lastName}`.trim()
    : record.deal?.company?.name ?? record.deal?.name ?? "Prepared for you";
  const balance = record.outstandingMinor ?? record.totalMinor - (record.amountPaidMinor ?? 0);

  return (
    <div className="portal-shell">
      <div className="portal-brand">
        <SprocketLogo size={24} />
        <span>{record.workspace.name}</span>
      </div>
      <main className="portal-card">
        <header className="portal-header">
          <div>
            <div className="portal-kicker">{isInvoice ? "Invoice" : "Quote"}</div>
            <h1>{record.number}</h1>
            <p>
              {recipient}
              {record.deal?.company ? ` · ${record.deal.company.name}` : ""}
            </p>
          </div>
          <Badge tone={record.status === "accepted" || record.status === "paid" ? "success" : record.status === "sent" ? "info" : "neutral"}>
            {record.status}
          </Badge>
        </header>

        <div className="portal-meta">
          {isInvoice ? (
            <>
              <div>
                <span>Issued</span>
                <strong>{record.issuedAt ? formatDate(record.issuedAt) : "—"}</strong>
              </div>
              <div>
                <span>Due</span>
                <strong>{record.dueAt ? formatDate(record.dueAt) : "—"}</strong>
              </div>
              <div>
                <span>Balance due</span>
                <strong>{money(balance, record.currency, record.currencyDecimals)}</strong>
              </div>
            </>
          ) : (
            <>
              <div>
                <span>Valid until</span>
                <strong>{record.validUntil ? formatDate(record.validUntil) : "—"}</strong>
              </div>
              <div>
                <span>Total</span>
                <strong>{money(record.totalMinor, record.currency, record.currencyDecimals)}</strong>
              </div>
            </>
          )}
        </div>

        <div className="portal-lines">
          <div className="portal-line portal-line-head">
            <span>Description</span>
            <span>Qty</span>
            <span>Unit price</span>
            <span>Amount</span>
          </div>
          {record.lines.map((line, index) => (
            <div className="portal-line" key={index}>
              <span>{line.description}</span>
              <span>{(line.quantityMilli / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 })}</span>
              <span>{money(line.unitPriceMinor, record.currency, record.currencyDecimals)}</span>
              <span>{money(line.totalMinor, record.currency, record.currencyDecimals)}</span>
            </div>
          ))}
        </div>

        <div className="portal-totals">
          <div>
            <span>Subtotal</span>
            <strong>{money(record.subtotalMinor, record.currency, record.currencyDecimals)}</strong>
          </div>
          {record.discountMinor ? (
            <div>
              <span>Discount</span>
              <strong>{money(-record.discountMinor, record.currency, record.currencyDecimals)}</strong>
            </div>
          ) : null}
          <div>
            <span>Tax</span>
            <strong>{money(record.taxMinor, record.currency, record.currencyDecimals)}</strong>
          </div>
          <div className="portal-grand-total">
            <span>Total</span>
            <strong>{money(record.totalMinor, record.currency, record.currencyDecimals)}</strong>
          </div>
          {isInvoice && record.amountPaidMinor ? (
            <>
              <div>
                <span>Paid</span>
                <strong>{money(record.amountPaidMinor, record.currency, record.currencyDecimals)}</strong>
              </div>
              <div className="portal-grand-total">
                <span>Balance due</span>
                <strong>{money(balance, record.currency, record.currencyDecimals)}</strong>
              </div>
            </>
          ) : null}
        </div>

        {record.notes ? (
          <div className="portal-notes">
            <h2>Notes</h2>
            <p>{record.notes}</p>
          </div>
        ) : null}

        <footer className="portal-actions">
          {!isInvoice && record.status === "sent" ? (
            <Button variant="primary" icon={<Check size={16} />} loading={accepting} onClick={() => void accept()}>
              Accept quote
            </Button>
          ) : null}
          {!isInvoice && record.status === "accepted" ? (
            <div className="portal-confirmation">
              <Check size={16} /> Quote accepted. The sender will follow up with an invoice.
            </div>
          ) : null}
          <a
            className="btn btn-outline"
            href={`/api/portal/${isInvoice ? "invoices" : "quotes"}/${token}/pdf`}
          >
            <Download size={15} /> Download PDF
          </a>
          {isInvoice ? (
            <span className="small muted">
              <FileText size={14} /> Contact the sender to arrange payment or record a bank transfer reference.
            </span>
          ) : null}
        </footer>
      </main>
    </div>
  );
}
