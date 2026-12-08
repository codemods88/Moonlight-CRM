import { useState } from "react";
import { PlugZap, RefreshCw, Trash2 } from "lucide-react";
import { Badge, Button, ConfirmDialog, ErrorState, Field, LoadingState, TextInput } from "../ui";
import { api, ApiError } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDateTime, formatNumber } from "../../lib/format";
import type { AiConnectionTest, AiStatus } from "../../types";

function keySourceLabel(source: AiStatus["provider"]["keySource"]): string {
  if (source === "workspace") return "Workspace secret AI_API_KEY";
  if (source === "environment") return "Server environment OPENAI_API_KEY";
  return "No key configured";
}

function budgetTone(used: number, limit: number): string {
  if (limit <= 0) return "";
  const ratio = used / limit;
  if (ratio >= 1) return "danger";
  if (ratio >= 0.8) return "warning";
  return "";
}

/**
 * Compact status shown next to the plan. The key form and the check live in the
 * AI provider section, so the same controls are never rendered twice.
 */
export function AiProviderSummary({ onManage }: { onManage: () => void }) {
  const { data, loading, error } = useApi<AiStatus>("/settings/ai-provider");

  if (loading && !data) {
    return (
      <div className="settings-card">
        <LoadingState label="Loading AI provider" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <h2 className="section-title">AI provider</h2>
        <div className="danger-box">{error ?? "Could not load the AI provider status."}</div>
        <Button variant="outline" style={{ marginTop: 12 }} onClick={onManage}>
          Manage AI provider
        </Button>
      </div>
    );
  }

  const provider = data.provider;
  return (
    <div className="settings-card">
      <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 className="section-title">AI provider</h2>
          <p className="small muted">
            The provider key, connection check and diagnostics live in the AI provider section.
          </p>
        </div>
        <Badge tone={provider.configured ? "success" : "warning"}>
          {provider.configured ? "Configured" : "No key"}
        </Badge>
      </div>

      <div className="detail-grid" style={{ marginTop: 14 }}>
        <div>
          <div className="detail-item-label">Key source</div>
          <div className="detail-item-value">
            {keySourceLabel(provider.keySource)}
            {provider.fingerprint ? <span className="tiny muted"> {provider.fingerprint}</span> : null}
          </div>
        </div>
        <div>
          <div className="detail-item-label">Endpoint</div>
          <div className="detail-item-value">
            <span className="mono">{provider.host}</span> · <span className="mono">{provider.model}</span>
          </div>
        </div>
      </div>

      {provider.lastCheck ? (
        <div className="tiny muted" style={{ marginTop: 10 }}>
          Last check {formatDateTime(provider.lastCheck.at)} · {provider.lastCheck.ok ? "passed" : "failed"} ·{" "}
          {provider.lastCheck.status === null ? "no HTTP response" : `HTTP ${provider.lastCheck.status}`}
        </div>
      ) : null}

      <Button variant="outline" style={{ marginTop: 14 }} onClick={onManage}>
        Manage AI provider
      </Button>
    </div>
  );
}

/**
 * Super Admin controls for the AI provider. Unlike the Copilot page this card
 * lives outside the Copilot entitlement, so a workspace can be configured and
 * verified before the plan that spends the tokens is assigned.
 */
export function AiProviderSection() {
  const toast = useToast();
  const { data, loading, error, reload } = useApi<AiStatus>("/settings/ai-provider");
  const [keyValue, setKeyValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [testResult, setTestResult] = useState<AiConnectionTest | null>(null);

  const saveKey = async () => {
    if (!keyValue.trim()) {
      toast.error("Enter the provider API key.");
      return;
    }
    setSaving(true);
    try {
      await api.put("/settings/secrets/AI_API_KEY", {
        value: keyValue.trim(),
        description: "AI Copilot provider key",
      });
      setKeyValue("");
      toast.success(data?.provider.configured ? "AI provider key replaced." : "AI provider key stored.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the provider key.");
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.post<AiConnectionTest>("/settings/ai-provider/test");
      setTestResult(result);
      const outcome = result.httpStatus === null ? "no HTTP response" : `HTTP ${result.httpStatus}`;
      if (result.ok) {
        toast.success(`Provider answered ${outcome} at ${result.host} for ${result.model}.`);
      } else {
        toast.error(`Connection test failed: ${outcome} at ${result.host}.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not test the AI provider.");
    } finally {
      setTesting(false);
      reload();
    }
  };

  const removeKey = async () => {
    setRemoving(true);
    try {
      // Clear either name the server reads as a workspace AI key, so a stale
      // secret cannot keep shadowing the deployment's OPENAI_API_KEY.
      for (const name of ["AI_API_KEY", "OPENAI_API_KEY"]) {
        await api.del(`/settings/secrets/${name}`).catch((err) => {
          if (!(err instanceof ApiError) || err.status !== 404) throw err;
        });
      }
      setRemoveOpen(false);
      setTestResult(null);
      toast.success("Workspace key removed. Copilot falls back to the server key if one is configured.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the provider key.");
    } finally {
      setRemoving(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="settings-card">
        <LoadingState label="Loading AI provider" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <ErrorState message={error ?? "Could not load the AI provider settings."} onRetry={reload} />
      </div>
    );
  }

  const provider = data.provider;
  const budget = data.budget;
  const budgetPercent = budget.limit > 0 ? Math.min(100, Math.round((budget.used / budget.limit) * 100)) : 0;

  return (
    <div className="settings-card">
      <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 className="section-title">
            <PlugZap size={16} /> AI provider
          </h2>
          <p className="small muted">
            Copilot calls an OpenAI-compatible endpoint. The workspace key is encrypted at rest and never returned to
            the browser.
          </p>
        </div>
        <Badge tone={provider.configured ? "success" : "warning"}>
          {provider.configured ? "Configured" : "No key"}
        </Badge>
      </div>

      <div className="detail-grid" style={{ marginTop: 16 }}>
        <div>
          <div className="detail-item-label">Key source</div>
          <div className="detail-item-value">{keySourceLabel(provider.keySource)}</div>
          {provider.fingerprint ? (
            <div className="tiny muted" style={{ marginTop: 4 }}>
              Fingerprint <span className="mono">{provider.fingerprint}</span>
            </div>
          ) : null}
        </div>
        <div>
          <div className="detail-item-label">Endpoint host</div>
          <div className="detail-item-value mono">{provider.host}</div>
          <div className="tiny muted" style={{ marginTop: 4 }}>
            Model <span className="mono">{provider.model}</span> · set by the server operator with AI_BASE_URL and
            AI_MODEL
          </div>
        </div>
      </div>

      {provider.keySource !== "workspace" ? (
        <div className="info-box" style={{ marginTop: 14 }}>
          {provider.keySource === "environment"
            ? "Copilot currently uses the server's OPENAI_API_KEY. A workspace key saved here takes precedence for this workspace."
            : "No key is configured. Store a workspace key here, or set OPENAI_API_KEY on the API server."}
        </div>
      ) : null}

      <div className="inline" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginTop: 16 }}>
        <Field
          label={provider.keySource === "workspace" ? "Replace provider key" : "Add provider key"}
          hint="Stored as the AI_API_KEY workspace secret and encrypted at rest."
        >
          <TextInput
            type="password"
            value={keyValue}
            autoComplete="new-password"
            placeholder="sk-..."
            aria-label="Provider API key"
            style={{ minWidth: 260 }}
            onChange={(event) => setKeyValue(event.target.value)}
          />
        </Field>
        <Button variant="primary" loading={saving} onClick={() => void saveKey()}>
          {provider.keySource === "workspace" ? "Replace key" : "Save key"}
        </Button>
      </div>

      <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginTop: 12 }}>
        <Button
          variant="outline"
          icon={<RefreshCw size={14} />}
          loading={testing}
          disabled={!provider.configured}
          onClick={() => void testConnection()}
        >
          Test connection
        </Button>
        {provider.keySource === "workspace" ? (
          <Button variant="ghost" icon={<Trash2 size={14} />} onClick={() => setRemoveOpen(true)}>
            Remove workspace key
          </Button>
        ) : null}
        <a className="small" href="/copilot" style={{ alignSelf: "center" }}>
          Open AI Copilot
        </a>
      </div>

      {testResult ? (
        <div className={testResult.ok ? "success-box" : "danger-box"} role="status" style={{ marginTop: 12 }}>
          <div className="strong">
            {testResult.ok ? "The provider answered correctly." : "The provider check failed."}
          </div>
          <div className="small" style={{ marginTop: 4 }}>
            {testResult.httpStatus === null ? "No HTTP response" : `HTTP ${testResult.httpStatus}`} ·{" "}
            <span className="mono">{testResult.host}</span> · <span className="mono">{testResult.model}</span>
          </div>
          {testResult.error ? <div className="small" style={{ marginTop: 4 }}>{testResult.error}</div> : null}
        </div>
      ) : null}

      <div style={{ marginTop: 16 }}>
        <div className="detail-item-label">Diagnostics</div>
        <div className="small" style={{ marginTop: 6 }}>
          {provider.lastCheck ? (
            <>
              Last check {formatDateTime(provider.lastCheck.at)} · {provider.lastCheck.ok ? "passed" : "failed"} ·{" "}
              {provider.lastCheck.status === null ? "no HTTP response" : `HTTP ${provider.lastCheck.status}`} ·{" "}
              <span className="mono">{provider.lastCheck.host}</span>
              {provider.lastCheck.error ? ` · ${provider.lastCheck.error}` : ""}
            </>
          ) : (
            "No connection check has run yet."
          )}
        </div>
        {provider.lastFailure ? (
          <div className="small" style={{ marginTop: 4 }}>
            Last failure {formatDateTime(provider.lastFailure.at)} ·{" "}
            {provider.lastFailure.status === null ? "no HTTP response" : `HTTP ${provider.lastFailure.status}`} ·{" "}
            <span className="mono">{provider.lastFailure.host}</span> · {provider.lastFailure.error}
          </div>
        ) : null}
      </div>

      <div style={{ marginTop: 16 }}>
        <div className="row-between">
          <div className="detail-item-label">Token budget this month</div>
          <div className="tiny muted">
            {budget.limit > 0
              ? `${formatNumber(budget.used)} of ${formatNumber(budget.limit)} tokens · ${formatNumber(budget.remaining)} remaining`
              : "No AI token allowance on this plan"}
          </div>
        </div>
        {budget.limit > 0 ? (
          <div className={`usage-meter ${budgetTone(budget.used, budget.limit)}`} role="presentation">
            <span style={{ width: `${budgetPercent}%` }} />
          </div>
        ) : null}
        <div className="tiny muted" style={{ marginTop: 6 }}>
          Checks run outside the token budget; summaries, drafts and proposals settle against it.
        </div>
      </div>

      <ConfirmDialog
        open={removeOpen}
        title="Remove the workspace key?"
        message="Copilot will fall back to the server's OPENAI_API_KEY. If the server has no key, Copilot stops until a key is stored again."
        confirmLabel="Remove key"
        loading={removing}
        onCancel={() => setRemoveOpen(false)}
        onConfirm={() => void removeKey()}
      />
    </div>
  );
}
