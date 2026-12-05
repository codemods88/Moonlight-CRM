import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Badge, Button, ConfirmDialog, Field, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import { formatDateTime } from "../../lib/format";

type ApiKeyRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  owner: { id: string; name: string; email: string } | null;
  serviceAccount: { id: string; name: string } | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

type ServiceAccount = { id: string; name: string; description: string | null; disabledAt: string | null };

type ApiData = {
  keys: ApiKeyRow[];
  serviceAccounts: ServiceAccount[];
  scopes: string[];
  permissionCatalog: { key: string; label: string }[];
  canManageAll: boolean;
  currentUserId: string;
};

const EXPIRY_OPTIONS = [30, 90, 180, 365];

export function ApiAccessSection() {
  const toast = useToast();
  const [data, setData] = useState<ApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("90");
  const [serviceAccountId, setServiceAccountId] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [newToken, setNewToken] = useState<{ name: string; token: string } | null>(null);
  const [serviceName, setServiceName] = useState("");
  const [serviceDescription, setServiceDescription] = useState("");
  const [creatingService, setCreatingService] = useState(false);
  const [deleteService, setDeleteService] = useState<ServiceAccount | null>(null);
  const [deletingService, setDeletingService] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.get<ApiData>("/api-keys"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load API keys.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleScope = (scope: string) => {
    setSelectedScopes((current) =>
      current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope],
    );
  };

  const createKey = async () => {
    if (!name.trim()) {
      toast.error("Name the key so you can identify it later.");
      return;
    }
    if (!selectedScopes.length) {
      toast.error("Choose at least one scope.");
      return;
    }
    setCreating(true);
    try {
      const result = await api.post<{ key: ApiKeyRow; token: string }>("/api-keys", {
        name: name.trim(),
        scopes: selectedScopes,
        expiresInDays: Number(expiresInDays),
        serviceAccountId: serviceAccountId || undefined,
      });
      setNewToken({ name: result.key.name, token: result.token });
      setName("");
      setSelectedScopes([]);
      setServiceAccountId("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the API key.");
    } finally {
      setCreating(false);
    }
  };

  const revokeKey = async (key: ApiKeyRow) => {
    try {
      await api.del(`/api-keys/${key.id}`);
      toast.success(`${key.name} revoked.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not revoke the key.");
    }
  };

  const rotateKey = async (key: ApiKeyRow) => {
    try {
      const result = await api.post<{ key: ApiKeyRow; token: string }>(`/api-keys/${key.id}/rotate`, {});
      setNewToken({ name: result.key.name, token: result.token });
      toast.success("Key rotated. Replace the old token in your integration.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rotate the key.");
    }
  };

  const createService = async () => {
    if (!serviceName.trim()) {
      toast.error("Name the service account.");
      return;
    }
    setCreatingService(true);
    try {
      await api.post("/service-accounts", {
        name: serviceName.trim(),
        description: serviceDescription.trim() || null,
      });
      setServiceName("");
      setServiceDescription("");
      toast.success("Service account created.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the service account.");
    } finally {
      setCreatingService(false);
    }
  };

  const removeService = async () => {
    if (!deleteService) return;
    setDeletingService(true);
    try {
      await api.del(`/service-accounts/${deleteService.id}`);
      toast.success("Service account and its keys deleted.");
      setDeleteService(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the service account.");
    } finally {
      setDeletingService(false);
    }
  };

  const copyToken = async () => {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken.token);
      toast.success("API token copied.");
    } catch {
      toast.error("Copy failed. Select the token and copy it manually.");
    }
  };

  if (loading && !data) {
    return <div className="settings-card small muted">Loading API access…</div>;
  }
  if (error || !data) {
    return (
      <div className="settings-card">
        <div className="danger-box">{error ?? "Could not load API access."}</div>
        <Button variant="outline" style={{ marginTop: 12 }} onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">
              <KeyRound size={16} /> API keys
            </h2>
            <p className="small muted">
              Scoped bearer tokens for integrations. The secret is shown once; store it in your secret manager.
            </p>
          </div>
          <Badge tone="neutral">{data.keys.filter((key) => !key.revokedAt).length} active</Badge>
        </div>

        <div className="stack gap-10" style={{ marginTop: 16 }}>
          <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
            <TextInput
              value={name}
              placeholder="e.g. Nightly sync"
              aria-label="API key name"
              style={{ minWidth: 220, flex: 1 }}
              onChange={(event) => setName(event.target.value)}
            />
            <Select
              aria-label="API key expiry"
              value={expiresInDays}
              style={{ width: 150 }}
              onChange={(event) => setExpiresInDays(event.target.value)}
            >
              {EXPIRY_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </Select>
            <Select
              aria-label="Service account"
              value={serviceAccountId}
              style={{ width: 210 }}
              onChange={(event) => setServiceAccountId(event.target.value)}
            >
              <option value="">Owned by me</option>
              {data.serviceAccounts
                .filter((service) => !service.disabledAt)
                .map((service) => (
                  <option key={service.id} value={service.id}>
                    {service.name}
                  </option>
                ))}
            </Select>
          </div>

          <div>
            <div className="strong" style={{ marginBottom: 8 }}>
              Scopes
            </div>
            <div
              className="small"
              style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}
            >
              {data.permissionCatalog
                .filter((permission) => data.scopes.includes(permission.key))
                .map((permission) => (
                  <label key={permission.key} className="inline" style={{ gap: 7, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={selectedScopes.includes(permission.key)}
                      onChange={() => toggleScope(permission.key)}
                    />
                    <span>
                      <span className="strong">{permission.label}</span>
                      <span className="tiny muted"> · {permission.key}</span>
                    </span>
                  </label>
                ))}
            </div>
          </div>

          <div>
            <Button variant="primary" icon={<Plus size={14} />} loading={creating} onClick={() => void createKey()}>
              Create key
            </Button>
          </div>
        </div>

        <div style={{ marginTop: 20 }}>
          {data.keys.map((key) => (
            <div className="recent-activity" key={key.id} style={{ alignItems: "flex-start" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="inline" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className="strong">{key.name}</span>
                  <Badge tone={key.revokedAt ? "danger" : "success"}>{key.revokedAt ? "Revoked" : "Active"}</Badge>
                  {key.serviceAccount ? <Badge tone="outline">{key.serviceAccount.name}</Badge> : null}
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  {key.prefix}… · {key.owner?.name ?? key.serviceAccount?.name ?? "Service account"} ·{" "}
                  {key.lastUsedAt ? `last used ${formatDateTime(key.lastUsedAt)}` : "never used"} · expires{" "}
                  {key.expiresAt ? formatDateTime(key.expiresAt) : "never"}
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  {key.scopes.join(", ")}
                </div>
              </div>
              {!key.revokedAt ? (
                <div className="inline" style={{ gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void rotateKey(key)}>
                    Rotate
                  </Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void revokeKey(key)}>
                    Revoke
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
          {!data.keys.length ? <div className="small muted">No API keys yet.</div> : null}
        </div>
      </div>

      <div className="settings-card">
        <h2 className="section-title">Service accounts</h2>
        <p className="small muted">
          A service account is a non-human owner for integration keys. It cannot sign in interactively.
        </p>
        <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          <TextInput
            value={serviceName}
            placeholder="Service account name"
            aria-label="Service account name"
            style={{ minWidth: 200, flex: 1 }}
            onChange={(event) => setServiceName(event.target.value)}
          />
          <TextInput
            value={serviceDescription}
            placeholder="Description (optional)"
            aria-label="Service account description"
            style={{ minWidth: 220, flex: 1 }}
            onChange={(event) => setServiceDescription(event.target.value)}
          />
          <Button variant="outline" icon={<Plus size={14} />} loading={creatingService} onClick={() => void createService()}>
            Add service account
          </Button>
        </div>
        <div style={{ marginTop: 14 }}>
          {data.serviceAccounts.map((service) => (
            <div className="recent-activity" key={service.id}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="strong">{service.name}</div>
                <div className="tiny muted">
                  {service.description || "No description"}
                  {service.disabledAt ? " · disabled" : ""}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={<Trash2 size={14} />}
                aria-label={`Delete ${service.name}`}
                onClick={() => setDeleteService(service)}
              >
                Delete
              </Button>
            </div>
          ))}
          {!data.serviceAccounts.length ? <div className="small muted">No service accounts yet.</div> : null}
        </div>
      </div>

      {newToken ? (
        <div className="settings-card" role="alert">
          <h2 className="section-title">Copy this token now</h2>
          <p className="small muted">
            {newToken.name} is ready. This is the only time the full secret is shown; the server stores a hash.
          </p>
          <div className="inline" style={{ gap: 8, marginTop: 10 }}>
            <TextInput
              readOnly
              value={newToken.token}
              aria-label="New API token"
              onFocus={(event) => event.target.select()}
            />
            <Button variant="primary" icon={<Copy size={14} />} onClick={() => void copyToken()}>
              Copy
            </Button>
            <Button variant="outline" onClick={() => setNewToken(null)}>
              Done
            </Button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteService)}
        title={`Delete ${deleteService?.name ?? "this service account"}?`}
        message="Every API key owned by this service account is revoked immediately. This cannot be undone."
        confirmLabel="Delete service account"
        loading={deletingService}
        onCancel={() => setDeleteService(null)}
        onConfirm={() => void removeService()}
      />
    </div>
  );
}
