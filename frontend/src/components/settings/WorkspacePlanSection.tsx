import { useEffect, useState } from "react";
import { Badge, Button, ErrorState, Field, LoadingState, Select } from "../ui";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useAuth } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { formatDateTime, formatNumber } from "../../lib/format";

type PlanLimits = {
  seats: number;
  aiTokensPerMonth: number;
  emailsPerMonth: number;
  automationRunsPerMonth: number;
  storageMb: number;
};

type Plan = {
  id: string;
  name: string;
  description: string;
  limits: PlanLimits;
};

type CurrentPlan = {
  plan: Pick<Plan, "id" | "name" | "description">;
  source: "default" | "manual" | "stripe";
  assignedAt: string | null;
  notes: string | null;
  modules: { id: string; name: string }[];
  limits: PlanLimits;
};

type UsageRow = {
  metric: string;
  label: string;
  unit: string;
  used: number;
  limit: number;
  remaining: number;
};

type PlanResponse = {
  current: CurrentPlan;
  plans: Plan[];
  usage: UsageRow[];
  canManagePlan: boolean;
};

export function WorkspacePlanSection() {
  const { refresh } = useAuth();
  const toast = useToast();
  const { data, loading, error, reload } = useApi<PlanResponse>("/settings/plan");
  const [selected, setSelected] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data?.current.plan.id) setSelected(data.current.plan.id);
  }, [data?.current.plan.id]);

  const savePlan = async () => {
    if (!data || !selected || selected === data.current.plan.id) return;
    setSaving(true);
    try {
      const result = await api.put<PlanResponse>("/settings/plan", { planId: selected });
      toast.success(`Workspace plan changed to ${result.current.plan.name}.`);
      setSelected(result.current.plan.id);
      await refresh();
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the workspace plan.");
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="settings-card">
        <LoadingState label="Loading workspace plan" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <ErrorState message={error ?? "Could not load the workspace plan."} onRetry={reload} />
      </div>
    );
  }

  const current = data.current;
  const selectedPlan = data.plans.find((plan) => plan.id === selected);
  const changed = selected !== current.plan.id;
  const sourceLabel =
    current.source === "manual"
      ? `Manually assigned${current.assignedAt ? ` ${formatDateTime(current.assignedAt)}` : ""}`
      : current.source === "stripe"
        ? "Managed by billing"
        : "Default plan for this workspace";

  return (
    <div className="settings-card">
      <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 className="section-title">Workspace plan</h2>
          <p className="small muted">
            The plan controls feature entitlements and monthly limits for everyone in this workspace.
          </p>
        </div>
        <Badge tone={current.source === "stripe" ? "success" : current.source === "manual" ? "info" : "outline"}>
          {sourceLabel}
        </Badge>
      </div>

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
          <div className="detail-item-label">Included limits</div>
          <div className="small" style={{ marginTop: 4 }}>
            {formatNumber(current.limits.seats)} seats · {formatNumber(current.limits.emailsPerMonth)} emails/month
          </div>
          <div className="tiny muted" style={{ marginTop: 2 }}>
            {formatNumber(current.limits.storageMb)} MB storage · {formatNumber(current.limits.automationRunsPerMonth)}{" "}
            automation runs/month
          </div>
        </div>
      </div>

      <div className="inline wrap" style={{ gap: 4, marginTop: 12 }}>
        {current.modules.map((module) => (
          <Badge key={module.id} tone="outline">
            {module.name}
          </Badge>
        ))}
      </div>

      <div style={{ marginTop: 20 }}>
        <div className="row-between">
          <div>
            <div className="strong">Usage this month</div>
            <div className="tiny muted">Metered against the limits included in this plan.</div>
          </div>
        </div>
        <div className="usage-list">
          {(data.usage ?? []).map((row) => {
            const percent = row.limit > 0 ? Math.min(100, Math.round((row.used / row.limit) * 100)) : 0;
            const tone = percent >= 100 ? "danger" : percent >= 80 ? "warning" : "";
            return (
              <div key={row.metric} className="usage-item">
                <div className="usage-item-head">
                  <span className="strong">{row.label}</span>
                  <span className="tiny muted">
                    {formatNumber(row.used)} / {formatNumber(row.limit)}
                  </span>
                </div>
                <div className={`usage-meter ${tone}`} role="presentation">
                  <span style={{ width: `${percent}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {data.canManagePlan ? (
        <>
          <div className="inline wrap" style={{ gap: 10, alignItems: "flex-end", marginTop: 16 }}>
            <Field label="Assign plan" hint="Changes apply immediately.">
              <Select
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
                style={{ minWidth: 220 }}
                aria-label="Workspace plan"
              >
                {data.plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button variant="primary" loading={saving} disabled={!changed} onClick={() => void savePlan()}>
              Save plan
            </Button>
          </div>

          {selectedPlan ? <p className="small muted" style={{ marginTop: 8 }}>{selectedPlan.description}</p> : null}
          {changed ? (
            <div className="info-box" style={{ marginTop: 10 }}>
              Saving will change entitlements for this workspace immediately.
            </div>
          ) : null}
        </>
      ) : (
        <div className="info-box" style={{ marginTop: 16 }}>
          This workspace is billed automatically. Change the plan from <strong>Billing &amp; subscription</strong>.
        </div>
      )}
      {current.notes ? <p className="tiny muted" style={{ marginTop: 10 }}>Note: {current.notes}</p> : null}
    </div>
  );
}
