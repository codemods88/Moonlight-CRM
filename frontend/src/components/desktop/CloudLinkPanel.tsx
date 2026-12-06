import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Cloud, CloudOff, Link2, RefreshCw, Unlink } from "lucide-react";
import { Badge, Button, ConfirmDialog, Field, LoadingState, TextInput } from "../ui";
import { ApiError, api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { useToast } from "../../lib/toast";

export type DesktopSyncStatus = {
  linked: boolean;
  cloudUrl: string | null;
  online: boolean;
  lastSyncAt: string | null;
  pending: number;
  lastError: string | null;
};

type DesktopWindow = Window & { desktop?: { isDesktop?: boolean } };

export function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && Boolean((window as DesktopWindow).desktop);
}

function normaliseCloudUrl(value: string): { url: string } | { error: string } {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return { error: "Enter the address of your Moonlight cloud instance." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: "Enter a valid URL, for example https://crm.example.com." };
  }
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    return { error: "Cloud links must use HTTPS. Plain HTTP is allowed only for localhost development." };
  }
  if (parsed.username || parsed.password) {
    return { error: "Do not put credentials in the cloud URL." };
  }
  return { url: trimmed };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return "The cloud API key was rejected. Create a new key in the cloud workspace and try again.";
    }
    if (error.status === 409) {
      return error.message || "This desktop already has local data and cannot be linked to that cloud workspace.";
    }
    return error.message || fallback;
  }
  return fallback;
}

function syncLabel(status: DesktopSyncStatus | null): { label: string; tone: "success" | "danger" | "neutral" } {
  if (!status?.linked) return { label: "Not linked", tone: "neutral" };
  return status.online
    ? { label: "Connected", tone: "success" }
    : { label: "Offline — changes queued", tone: "danger" };
}

export function CloudLinkPanel({ canManage }: { canManage: boolean }) {
  const toast = useToast();
  const [status, setStatus] = useState<DesktopSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [cloudUrl, setCloudUrl] = useState("");
  const [token, setToken] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const requestSequence = useRef(0);
  const mounted = useRef(true);

  const refresh = useCallback(async (quiet = false) => {
    const requestId = ++requestSequence.current;
    if (!quiet) setLoading(true);
    try {
      const next = await api.get<DesktopSyncStatus>("/desktop/sync/status");
      if (!mounted.current || requestId !== requestSequence.current) return;
      setStatus(next);
      setStatusError(null);
    } catch (error) {
      if (!mounted.current || requestId !== requestSequence.current) return;
      setStatusError(errorMessage(error, "Could not read the desktop sync status."));
    } finally {
      if (mounted.current && requestId === requestSequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 5_000);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  const link = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const normalised = normaliseCloudUrl(cloudUrl);
    if ("error" in normalised) {
      setFormError(normalised.error);
      return;
    }
    if (!token.trim()) {
      setFormError("Paste a cloud workspace API key.");
      return;
    }
    setLinkBusy(true);
    try {
      await api.post("/desktop/sync/link", {
        cloudUrl: normalised.url,
        token: token.trim(),
      });
      setToken("");
      toast.success("This desktop is linked to the cloud workspace.");
      await refresh();
    } catch (error) {
      setFormError(errorMessage(error, "Could not link this desktop. Check the address and API key."));
    } finally {
      setLinkBusy(false);
    }
  };

  const syncNow = async () => {
    setSyncBusy(true);
    try {
      await api.post("/desktop/sync/now", {});
      toast.success("Sync started.");
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error, "Could not start a sync."));
    } finally {
      setSyncBusy(false);
    }
  };

  const disconnect = async () => {
    setDisconnectBusy(true);
    try {
      await api.del("/desktop/sync/link");
      setDisconnectOpen(false);
      toast.success("This desktop is no longer linked to the cloud workspace.");
      await refresh();
    } catch (error) {
      toast.error(errorMessage(error, "Could not disconnect this desktop."));
    } finally {
      setDisconnectBusy(false);
    }
  };

  const state = syncLabel(status);
  const pending = status?.pending ?? 0;

  return (
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="section-title">Desktop sync</h2>
            <p className="small muted" style={{ marginTop: 4 }}>
              Keep this offline desktop and a Moonlight cloud workspace in step. Business records sync; credentials and
              sessions stay on their own instance.
            </p>
          </div>
          <Badge tone={state.tone}>
            {status?.linked ? (
              status.online ? (
                <Cloud size={12} />
              ) : (
                <CloudOff size={12} />
              )
            ) : (
              <Unlink size={12} />
            )}
            {state.label}
          </Badge>
        </div>

        {loading && !status ? <LoadingState label="Reading desktop sync status" /> : null}

        {statusError ? (
          <div className="danger-box" role="alert" style={{ marginTop: 14 }}>
            {statusError}
          </div>
        ) : null}

        {status && !statusError ? (
          <>
            <div className="desktop-sync-status" style={{ marginTop: 18 }}>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Cloud workspace</span>
                <span className="desktop-sync-metric-value">
                  {status.linked && status.cloudUrl ? status.cloudUrl : "Not linked"}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Connection</span>
                <span className="desktop-sync-metric-value">
                  <span
                    className={`desktop-sync-dot ${status.linked && status.online ? "is-online" : "is-offline"}`}
                    aria-hidden="true"
                  />
                  {status.linked ? (status.online ? "Online" : "Offline") : "Not linked"}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Last successful sync</span>
                <span className="desktop-sync-metric-value">
                  {status.lastSyncAt ? formatDateTime(status.lastSyncAt) : "Never"}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Waiting to sync</span>
                <span className="desktop-sync-metric-value" aria-live="polite">
                  {pending === 1 ? "1 change" : `${pending.toLocaleString("en-US")} changes`}
                </span>
              </div>
            </div>

            {status.lastError ? (
              <div className="danger-box" role="alert" style={{ marginTop: 14 }}>
                <span className="strong">Last sync error:</span> {status.lastError}
              </div>
            ) : null}

            {status.linked ? (
              <div className="desktop-sync-actions" style={{ marginTop: 18 }}>
                <Button
                  variant="primary"
                  icon={<RefreshCw size={14} />}
                  loading={syncBusy}
                  onClick={() => void syncNow()}
                  disabled={!canManage}
                >
                  Sync now
                </Button>
                <Button
                  variant="danger"
                  icon={<Unlink size={14} />}
                  onClick={() => setDisconnectOpen(true)}
                  disabled={!canManage}
                >
                  Disconnect
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {!status?.linked && canManage ? (
        <form className="settings-card desktop-sync-form" onSubmit={(event) => void link(event)}>
          <div>
            <h2 className="section-title">Link to cloud</h2>
            <p className="small muted" style={{ marginTop: 4 }}>
              Create a workspace API key in the cloud instance under Settings → API access, then paste it here. The local
              desktop service encrypts the key at rest; its local encryption key is protected by the operating system
              credential store when one is available. The key is never shown to the app window again.
            </p>
          </div>

          <Field
            label="Cloud URL"
            required
            hint="The public HTTPS address of the Moonlight instance, for example https://crm.example.com."
          >
            <TextInput
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://crm.example.com"
              value={cloudUrl}
              onChange={(event) => setCloudUrl(event.target.value)}
              disabled={linkBusy}
              required
            />
          </Field>

          <Field
            label="Workspace API key"
            required
            hint="The key is sent to the local desktop service and stored encrypted. It is not saved in browser storage."
          >
            <TextInput
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="mk_…"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              disabled={linkBusy}
              required
            />
          </Field>

          {formError ? (
            <div className="danger-box" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="inline-note">
            Linking does not copy mailbox passwords, API keys, sessions or other instance credentials to this computer.
          </div>

          <div className="desktop-sync-actions">
            <Button type="submit" variant="primary" icon={<Link2 size={14} />} loading={linkBusy}>
              Link desktop
            </Button>
          </div>
        </form>
      ) : null}

      {!status?.linked && !canManage ? (
        <div className="info-box">Only an administrator can link this desktop to a cloud workspace.</div>
      ) : null}

      <ConfirmDialog
        open={disconnectOpen}
        title="Disconnect this desktop?"
        message={
          <>
            Local records stay on this computer and changes already sent to the cloud are kept. New changes will no
            longer synchronise until you link again.
          </>
        }
        confirmLabel="Disconnect"
        loading={disconnectBusy}
        onCancel={() => setDisconnectOpen(false)}
        onConfirm={() => void disconnect()}
      />
    </div>
  );
}
