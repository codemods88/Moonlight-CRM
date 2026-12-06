import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, Check, Loader2, ReceiptText, ShieldCheck } from "lucide-react";
import { SprocketLogo } from "../components/Logo";
import { Badge, Button } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useApi, useTitle } from "../lib/hooks";

type PlanLimits = {
  seats: number;
  aiTokensPerMonth: number;
  emailsPerMonth: number;
  automationRunsPerMonth: number;
  storageMb: number;
};

type PricingPlan = {
  id: string;
  name: string;
  description: string;
  limits: PlanLimits;
  modules: string[];
  pricing: { currency: string; currencyDecimals: number; monthlyMinor: number };
  sellable: boolean;
  checkoutAvailable: boolean;
};

type Catalog = {
  configured: boolean;
  trialDays: number;
  plans: PricingPlan[];
};

const MODULE_LABELS: Record<string, string> = {
  "crm.core": "CRM contacts, companies, deals & tasks",
  "CRM Core": "CRM contacts, companies, deals & tasks",
  "mail.core": "Shared mailbox access",
  "Mailbox Core": "Shared mailbox access",
  "mail.operations": "Inbox operations, routing & quarantine",
  "Mail Operations": "Inbox operations, routing & quarantine",
  "automation.workflows": "Automation workflows & webhooks",
  Automation: "Automation workflows & webhooks",
  revenue: "Quotes, invoices & customer portal",
  Revenue: "Quotes, invoices & customer portal",
  "ai.copilot": "AI Copilot & drafting",
  "AI Copilot": "AI Copilot & drafting",
  "enterprise.security": "Enterprise security controls",
  "Enterprise Security": "Enterprise security controls",
};

function moduleLabel(id: string): string {
  return MODULE_LABELS[id] ?? id.replace(/\./g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function priceLabel(plan: PricingPlan): string {
  if (plan.pricing.monthlyMinor === 0) return "Free";
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: plan.pricing.currency,
    minimumFractionDigits: plan.pricing.currencyDecimals,
    maximumFractionDigits: plan.pricing.currencyDecimals,
  }).format(plan.pricing.monthlyMinor / 10 ** plan.pricing.currencyDecimals);
}

export default function PricingPage() {
  useTitle("Pricing");
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const requestedPlan = params.get("plan");
  const { user } = useAuth();
  const { data, loading, error } = useApi<Catalog>("/billing/catalog");
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const startCheckout = async (planId: string) => {
    setActionError(null);
    if (!user) {
      navigate(`/signup?plan=${encodeURIComponent(planId)}`);
      return;
    }
    if (user.bootstrapSetupRequired) {
      navigate("/setup");
      return;
    }
    if (!user.workspace) {
      navigate("/onboarding");
      return;
    }
    setBusyPlan(planId);
    try {
      const result = await api.post<{ url: string }>("/billing/checkout", { planId });
      window.location.assign(result.url);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not start checkout.");
      setBusyPlan(null);
    }
  };

  const requestInvoice = async (planId: string) => {
    setActionError(null);
    if (!user) {
      navigate(`/signup?plan=${encodeURIComponent(planId)}`);
      return;
    }
    if (!user.workspace) {
      navigate("/onboarding");
      return;
    }
    setBusyPlan(`invoice:${planId}`);
    try {
      const result = await api.post<{ invoiceUrl: string | null }>("/billing/invoice", { planId });
      if (result.invoiceUrl) window.location.assign(result.invoiceUrl);
      else setActionError("The invoice has been created. Stripe will email it to you.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not create the invoice.");
    } finally {
      setBusyPlan(null);
    }
  };

  return (
    <div className="pricing-shell">
      <nav className="pricing-nav">
        <Link to="/" className="pricing-brand">
          <SprocketLogo size={26} /> Moonlight CRM
        </Link>
        <div className="inline" style={{ gap: 16 }}>
          <Link to="/login">Log in</Link>
          <Link to="/signup" className="btn btn-primary btn-sm">
            Start free
          </Link>
        </div>
      </nav>

      <main className="pricing-content">
        <section className="pricing-hero">
          <Badge tone="info">Built for customer operations</Badge>
          <h1>One workspace for the whole customer journey.</h1>
          <p>
            Start with the CRM backbone, then add shared inbox operations, automation and revenue documents as
            your team grows. Card subscriptions on paid tiers include a {data?.trialDays ?? 14}-day free trial;
            invoice billing starts immediately.
          </p>
          <div className="inline wrap" style={{ gap: 8, justifyContent: "center", marginTop: 22 }}>
            <span className="pricing-assurance">
              <ShieldCheck size={15} /> Cancel anytime
            </span>
            <span className="pricing-assurance">
              <ReceiptText size={15} /> VAT/GST calculated at checkout
            </span>
          </div>
        </section>

        {actionError ? (
          <div className="danger-box" role="alert" style={{ maxWidth: 720, margin: "0 auto 20px" }}>
            {actionError}
          </div>
        ) : null}
        {error ? (
          <div className="danger-box" role="alert" style={{ maxWidth: 720, margin: "0 auto 20px" }}>
            {error}
          </div>
        ) : null}

        {loading && !data ? (
          <div className="pricing-loading">
            <Loader2 size={22} className="spin-icon" /> Loading plans…
          </div>
        ) : (
          <div className="pricing-grid">
            {(data?.plans ?? []).map((plan) => {
              const paid = plan.id !== "core";
              const checkoutBusy = busyPlan === plan.id;
              const invoiceBusy = busyPlan === `invoice:${plan.id}`;
              return (
                <article
                  key={plan.id}
                  className={`pricing-card ${plan.id === "growth" || plan.id === requestedPlan ? "featured" : ""}`}
                  aria-label={`${plan.name} plan`}
                >
                  {plan.id === requestedPlan ? <div className="pricing-ribbon">Selected</div> : null}
                  {plan.id === "growth" && plan.id !== requestedPlan ? <div className="pricing-ribbon">Most popular</div> : null}
                  <div className="pricing-card-head">
                    <h2>{plan.name}</h2>
                    <p>{plan.description}</p>
                  </div>
                  <div className="pricing-amount">
                    <strong>{priceLabel(plan)}</strong>
                    {paid ? <span>{plan.pricing.monthlyMinor === 0 ? "" : "/ month"}</span> : null}
                  </div>
                  <div className="pricing-limit">{plan.limits.seats.toLocaleString()} seats included</div>

                  <ul className="pricing-features">
                    {plan.modules.map((module) => (
                      <li key={module}>
                        <Check size={15} /> {moduleLabel(module)}
                      </li>
                    ))}
                    <li>
                      <Check size={15} /> {plan.limits.emailsPerMonth.toLocaleString()} emails / month
                    </li>
                    {plan.limits.automationRunsPerMonth > 0 ? (
                      <li>
                        <Check size={15} /> {plan.limits.automationRunsPerMonth.toLocaleString()} automation runs / month
                      </li>
                    ) : null}
                    {plan.limits.aiTokensPerMonth > 0 ? (
                      <li>
                        <Check size={15} /> {plan.limits.aiTokensPerMonth.toLocaleString()} AI tokens / month
                      </li>
                    ) : null}
                    <li>
                      <Check size={15} /> {plan.limits.storageMb.toLocaleString()} MB storage
                    </li>
                  </ul>

                  {paid ? (
                    <div className="pricing-actions">
                      <Button
                        variant="primary"
                        loading={checkoutBusy}
                        disabled={!plan.checkoutAvailable || Boolean(busyPlan)}
                        onClick={() => void startCheckout(plan.id)}
                      >
                        {user ? "Start checkout" : "Create account"} <ArrowRight size={15} />
                      </Button>
                      <Button
                        variant="outline"
                        loading={invoiceBusy}
                        disabled={!plan.checkoutAvailable || Boolean(busyPlan)}
                        onClick={() => void requestInvoice(plan.id)}
                      >
                        Pay by invoice
                      </Button>
                      {!plan.checkoutAvailable ? (
                        <p className="tiny muted" style={{ marginTop: 6 }}>
                          {data?.configured
                            ? "This plan is not available online yet. Contact us to arrange billing."
                            : "Online checkout is not configured on this instance. Ask the operator to enable billing."}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <Button variant="outline" onClick={() => navigate("/signup")}>
                      Create a free account <ArrowRight size={15} />
                    </Button>
                  )}
                </article>
              );
            })}
          </div>
        )}

        <p className="pricing-footnote">
          All prices are exclusive of applicable taxes. Paid subscriptions renew monthly until cancelled. See the{" "}
          <Link to="/legal/eula">End User Licence Agreement</Link> and{" "}
          <Link to="/legal/dpa">Data Processing Addendum</Link>.
        </p>
      </main>

      <footer className="pricing-footer">
        <span>Moonlight CRM</span>
        <div className="inline" style={{ gap: 16 }}>
          <Link to="/legal/eula">EULA</Link>
          <Link to="/legal/dpa">DPA</Link>
          <Link to="/legal/privacy">Privacy</Link>
          <Link to="/login">Log in</Link>
        </div>
      </footer>
    </div>
  );
}
