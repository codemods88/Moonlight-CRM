import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ExternalLink, ReceiptText } from "lucide-react";
import { Badge, Button, ErrorState, LoadingState } from "../ui";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";

type BillingStatus = {
  configured: boolean;
  webhookConfigured: boolean;
  trialDays: number;
  planId: string;
  source: string;
  status: string;
  provider: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canManagePortal: boolean;
};

type Response = {
  status: BillingStatus;
  current: { plan: { id: string; name: string; description: string } };
};

export function BillingSection() {
  const toast = useToast();
  const [params] = useSearchParams();
  const { data, loading, error, reload } = useApi<Response>("/billing/status");
  const [busy, setBusy] = useState(false);

  const openPortal = async () => {
    setBusy(true);
    try {
      const result = await api.post<{ url: string }>("/billing/portal");
      window.location.assign(result.url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open the billing portal.");
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="settings-card">
        <LoadingState label="Loading billing" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <ErrorState message={error ?? "Could not load billing."} onRetry={reload} />
      </div>
    );
  }

  const { status, current } = data;
  const trial = status.trialEndsAt ? new Date(status.trialEndsAt) : null;
  const periodEnd = status.currentPeriodEnd ? new Date(status.currentPeriodEnd) : null;

  return (
    <div className="settings-card">
      <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 className="section-title">Billing & subscription</h2>
          <p className="small muted">Manage your plan, payment method and invoices without contacting support.</p>
        </div>
        <Badge tone={status.source === "stripe" ? "success" : status.source === "manual" ? "info" : "outline"}>
          {status.source === "stripe" ? "Stripe subscription" : status.source === "manual" ? "Manual plan" : "Default plan"}
        </Badge>
      </div>

      {params.get("billing") === "success" ? (
        <div className="info-box" style={{ marginTop: 14 }}>
          Checkout complete. Your plan will update as soon as Stripe confirms the subscription.
        </div>
      ) : null}

      <div className="detail-grid" style={{ marginTop: 16 }}>
        <div>
          <div className="detail-item-label">Current plan</div>
          <div className="strong" style={{ fontSize: 20, marginTop: 4 }}>
            {current.plan.name}
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            {current.plan.description}
          </div>
        </div>
        <div>
          <div className="detail-item-label">Subscription</div>
          <div className="small" style={{ marginTop: 4 }}>
            Status: <span className="strong">{status.status}</span>
          </div>
          {trial ? (
            <div className="small" style={{ marginTop: 2 }}>
              Trial ends {formatDate(trial)}
            </div>
          ) : null}
          {periodEnd ? (
            <div className="small" style={{ marginTop: 2 }}>
              {status.cancelAtPeriodEnd ? "Access ends" : "Renews"} {formatDate(periodEnd)}
            </div>
          ) : null}
          {!status.configured ? (
            <div className="tiny muted" style={{ marginTop: 4 }}>
              Online billing is not configured on this instance. An operator can assign a plan below.
            </div>
          ) : null}
        </div>
      </div>

      <div className="inline wrap" style={{ gap: 8, marginTop: 16 }}>
        <Link to="/pricing" className="btn btn-primary">
          <ReceiptText size={15} /> See plans
        </Link>
        {status.canManagePortal ? (
          <Button variant="outline" loading={busy} onClick={() => void openPortal()}>
            <ExternalLink size={15} /> Manage billing
          </Button>
        ) : null}
      </div>

      {status.configured && !status.webhookConfigured ? (
        <div className="info-box" style={{ marginTop: 14 }}>
          Billing webhooks are not configured. Plan changes will not sync until the operator adds the webhook secret.
        </div>
      ) : null}
    </div>
  );
}
