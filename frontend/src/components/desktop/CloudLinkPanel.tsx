import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Cloud, CloudOff, HardDrive, Link2, RefreshCw, Unlink } from "lucide-react";
import { Badge, Button, ConfirmDialog, Field, LoadingState, TextInput } from "../ui";
import { ApiError, api } from "../../lib/api";
import { formatDate, formatDateTime, truncate } from "../../lib/format";
import { useToast } from "../../lib/toast";

export type DesktopSyncStatus = {
  linked: boolean;
  cloudUrl: string | null;
  online: boolean;
  lastSyncAt: string | null;
  pending: number;
  conflicts?: number;
  localRecords: number;
  adoptionPending: boolean;
  lastError: string | null;
};

type DesktopConflict = {
  entityType: string;
  entityId: string;
  label: string;
  operation: string;
  error: string;
  serverDeleted?: boolean;
  reason?: string;
  createdAt: string;
  local?: Record<string, unknown> | null;
  server?: Record<string, unknown> | null;
};

const CONFLICT_HIDDEN_FIELDS = new Set(["id", "workspaceId", "createdAt", "updatedAt", "deletedAt"]);
const CONFLICT_FIELD_LIMIT = 5;

function isComplexValue(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

function isDateField(field: string): boolean {
  return field.endsWith("At") || field.endsWith("Date");
}

/** Desktop journal dates are epoch milliseconds; cloud rows are ISO text. */
function conflictTimestamp(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** Blank strings and missing values read the same to a person. */
function conflictValuesMatch(field: string, left: unknown, right: unknown): boolean {
  if (isDateField(field)) {
    const leftTime = conflictTimestamp(left);
    const rightTime = conflictTimestamp(right);
    // Compare the instant, not the encoding, so the same moment is not listed.
    if (leftTime !== null && rightTime !== null) return leftTime === rightTime;
  }
  const normalize = (value: unknown) =>
    value === null || value === undefined || value === "" ? "" : String(value);
  return normalize(left) === normalize(right);
}

function conflictFieldLabel(field: string): string {
  const spaced = field.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function conflictValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const dateField = isDateField(field);
  const dateOnly = field.endsWith("Date") && !field.endsWith("At");
  const format = (date: Date) => (dateOnly ? formatDate(date) : formatDateTime(date));
  if (typeof value === "number") {
    if (dateField && Number.isFinite(value)) return format(new Date(value));
    return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  const text = String(value);
  if (dateField) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) return format(date);
  }
  return truncate(text, 60);
}

/**
 * The fields where the desktop and the cloud disagree, so the version choice is
 * informed. Opaque reference ids and structured values are left out.
 */
function conflictChanges(conflict: DesktopConflict): {
  rows: { field: string; label: string; local: string; cloud: string }[];
  hidden: number;
  hasBoth: boolean;
} {
  const local = conflict.local;
  const server = conflict.server;
  if (!local || !server) return { rows: [], hidden: 0, hasBoth: false };
  const fields = [...new Set([...Object.keys(local), ...Object.keys(server)])].sort();
  const rows: { field: string; label: string; local: string; cloud: string }[] = [];
  let hidden = 0;
  for (const field of fields) {
    if (CONFLICT_HIDDEN_FIELDS.has(field) || field.endsWith("Id")) continue;
    const left = local[field];
    const right = server[field];
    if (isComplexValue(left) || isComplexValue(right)) continue;
    if (conflictValuesMatch(field, left, right)) continue;
    if (rows.length >= CONFLICT_FIELD_LIMIT) {
      hidden += 1;
      continue;
    }
    rows.push({
      field,
      label: conflictFieldLabel(field),
      local: conflictValue(field, left),
      cloud: conflictValue(field, right),
    });
  }
  return { rows, hidden, hasBoth: true };
}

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
    if (error.code === "DESKTOP_CLOUD_NOT_EMPTY") {
      return "That cloud workspace already has records. Create a new, empty cloud workspace for this desktop's first connection.";
    }
    if (error.code === "DESKTOP_ADOPTION_FAILED") {
      return error.message || "The cloud workspace rejected part of the local data. No local records were removed.";
    }
    if (error.status === 409) {
      return error.message || "This desktop cannot be linked to that cloud workspace.";
    }
    return error.message || fallback;
  }
  return fallback;
}

function syncLabel(status: DesktopSyncStatus | null): { label: string; tone: "success" | "danger" | "neutral" } {
  if (!status?.linked) return { label: "Local only", tone: "neutral" };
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
  const [adoptOpen, setAdoptOpen] = useState(false);
  const [adoptBusy, setAdoptBusy] = useState(false);
  const [pendingLink, setPendingLink] = useState<{ cloudUrl: string; token: string } | null>(null);
  const [conflicts, setConflicts] = useState<DesktopConflict[]>([]);
  const [resolveBusy, setResolveBusy] = useState<string | null>(null);
  const [useCloudTarget, setUseCloudTarget] = useState<DesktopConflict | null>(null);
  const [discardTarget, setDiscardTarget] = useState<DesktopConflict | null>(null);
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
      if (next.linked && (next.conflicts ?? 0) > 0) {
        const list = await api.get<{ conflicts: DesktopConflict[] }>("/desktop/sync/conflicts");
        if (mounted.current && requestId === requestSequence.current) setConflicts(list.conflicts);
      } else if (mounted.current && requestId === requestSequence.current) {
        setConflicts([]);
      }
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

  const sendLink = async (target: { cloudUrl: string; token: string }, adoptLocal: boolean) => {
    setFormError(null);
    if (adoptLocal) setAdoptBusy(true);
    else setLinkBusy(true);
    try {
      await api.post("/desktop/sync/link", {
        cloudUrl: target.cloudUrl,
        token: target.token,
        adoptLocal,
      });
      setToken("");
      setAdoptOpen(false);
      setPendingLink(null);
      toast.success(
        adoptLocal
          ? "This local workspace is now connected to the cloud and its records were uploaded."
          : "This desktop is linked to the cloud workspace.",
      );
      await refresh();
    } catch (error) {
      if (!adoptLocal && error instanceof ApiError && error.code === "DESKTOP_LOCAL_DATA") {
        setPendingLink(target);
        setAdoptOpen(true);
        return;
      }
      if (adoptLocal) {
        setAdoptOpen(false);
        // Pick up the durable resume marker so the next confirmation explains that it resumes.
        void refresh(true);
      }
      setFormError(errorMessage(error, "Could not link this desktop. Check the address and API key."));
    } finally {
      setLinkBusy(false);
      setAdoptBusy(false);
    }
  };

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
    await sendLink({ cloudUrl: normalised.url, token: token.trim() }, false);
  };

  const connectPending = async () => {
    if (!pendingLink) return;
    await sendLink(pendingLink, true);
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

  const resolveConflict = async (
    conflict: DesktopConflict,
    resolution: "keep-local" | "use-cloud" | "discard-local",
  ) => {
    const key = `${conflict.entityType}:${conflict.entityId}`;
    setResolveBusy(key);
    try {
      await api.post("/desktop/sync/conflicts/resolve", {
        entityType: conflict.entityType,
        entityId: conflict.entityId,
        resolution,
      });
      setUseCloudTarget(null);
      setDiscardTarget(null);
      toast.success(
        resolution === "keep-local"
          ? "Your version was saved on this computer and sent to the cloud."
          : resolution === "discard-local"
            ? "The local change was discarded."
            : conflict.serverDeleted
              ? "The local copy was removed because the cloud record was deleted."
              : "The cloud version replaced the local copy.",
      );
      await refresh(true);
    } catch (error) {
      toast.error(errorMessage(error, "Could not resolve that change."));
    } finally {
      setResolveBusy(null);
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
            <h2 className="section-title">Desktop data</h2>
            <p className="small muted" style={{ marginTop: 4 }}>
              {status?.linked
                ? "This desktop has its own local database and shares business records with the cloud workspace. Credentials and sessions stay on their own instance."
                : "This desktop is independent. All CRM data stays in a local database on this computer, and no internet connection is required."}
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
              <HardDrive size={12} />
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
                <span className="desktop-sync-metric-label">Data storage</span>
                <span className="desktop-sync-metric-value">
                  {status.linked ? "This computer + cloud" : "This computer only"}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Cloud workspace</span>
                <span className="desktop-sync-metric-value">
                  {status.linked && status.cloudUrl ? status.cloudUrl : "Not connected"}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Local records</span>
                <span className="desktop-sync-metric-value">
                  {status.localRecords.toLocaleString("en-US")}
                </span>
              </div>
              <div className="desktop-sync-metric">
                <span className="desktop-sync-metric-label">Connection</span>
                <span className="desktop-sync-metric-value">
                  <span
                    className={`desktop-sync-dot ${status.linked && status.online ? "is-online" : "is-offline"}`}
                    aria-hidden="true"
                  />
                  {status.linked ? (status.online ? "Online" : "Offline") : "Local only"}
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

            {!status.linked ? (
              <div className="info-box" style={{ marginTop: 14 }}>
                <span className="strong">Local-only mode.</span> You can keep using this desktop without a cloud
                account or internet connection. Everything stays in the local database until you choose to connect a
                cloud workspace below.
              </div>
            ) : null}

            {status.lastError ? (
              <div className="danger-box" role="alert" style={{ marginTop: 14 }}>
                <span className="strong">Last sync error:</span> {status.lastError}
              </div>
            ) : null}

            {status.linked && (status.conflicts ?? 0) > 0 ? (
              <div className="stack gap-12" style={{ marginTop: 18 }}>
                <div>
                  <h3 className="section-title">Changes that could not sync</h3>
                  <p className="small muted" style={{ marginTop: 4 }}>
                    {status.conflicts === 1
                      ? "1 local change could not be applied."
                      : `${(status.conflicts ?? 0).toLocaleString("en-US")} local changes could not be applied.`}{" "}
                    Each one is kept on this computer until you choose what to do with it.
                  </p>
                </div>
                {conflicts.map((conflict) => {
                  const key = `${conflict.entityType}:${conflict.entityId}`;
                  const rejected = conflict.reason === "validation" || conflict.reason === "dependency";
                  const comparison = conflictChanges(conflict);
                  return (
                    <div className="info-box" key={key}>
                      <span className="strong">{conflict.label}</span>{" "}
                      <span className="small muted">
                        {conflict.operation === "delete"
                          ? "was deleted on this computer"
                          : "was edited on this computer"}
                      </span>
                      <p className="small muted" style={{ marginTop: 4 }}>
                        {conflict.error}
                      </p>
                      {comparison.rows.length ? (
                        <div className="table-scroll" style={{ marginTop: 10 }}>
                          <table className="mapping-table">
                            <thead>
                              <tr>
                                <th>Field</th>
                                <th>This computer</th>
                                <th>Cloud</th>
                              </tr>
                            </thead>
                            <tbody>
                              {comparison.rows.map((change) => (
                                <tr key={change.field}>
                                  <td>{change.label}</td>
                                  <td>{change.local}</td>
                                  <td>{change.cloud}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : comparison.hasBoth ? (
                        <p className="small muted" style={{ marginTop: 6 }}>
                          The local and cloud copies differ in fields this panel does not show.
                        </p>
                      ) : null}
                      {comparison.hidden > 0 ? (
                        <p className="small muted" style={{ marginTop: 4 }}>
                          {comparison.hidden} more field{comparison.hidden === 1 ? "" : "s"} differ.
                        </p>
                      ) : null}
                      <div className="desktop-sync-actions" style={{ marginTop: 10 }}>
                        <Button
                          variant="primary"
                          loading={resolveBusy === key}
                          disabled={!canManage || resolveBusy !== null}
                          onClick={() => void resolveConflict(conflict, "keep-local")}
                        >
                          Keep my version
                        </Button>
                        {rejected ? (
                          <Button
                            variant="secondary"
                            disabled={!canManage || resolveBusy !== null}
                            onClick={() => setDiscardTarget(conflict)}
                          >
                            Discard my change
                          </Button>
                        ) : (
                          <Button
                            variant="secondary"
                            disabled={!canManage || resolveBusy !== null}
                            onClick={() => setUseCloudTarget(conflict)}
                          >
                            Use cloud version
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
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
            <h2 className="section-title">Connect to cloud (optional)</h2>
            <p className="small muted" style={{ marginTop: 4 }}>
              Stay local-only for as long as you like. When you are ready to share, create a workspace API key in a new
              cloud instance under Settings → API access. If this desktop already has records, you will be asked before
              they are uploaded. Use a new, empty cloud workspace for the first connection. The local service encrypts
              the key at rest; its key is protected by the operating system credential store when one is available.
            </p>
            {status?.adoptionPending ? (
              <div className="info-box">
                A previous upload did not finish. Connect again to resume it; records the cloud already received are
                skipped.
              </div>
            ) : null}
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
            Local records stay on this computer after connecting. Other local users do not get cloud accounts; their
            records are assigned to the cloud API-key owner. Mailbox passwords, API keys, sessions and other instance
            credentials are never copied.
          </div>

          <div className="desktop-sync-actions">
            <Button type="submit" variant="primary" icon={<Link2 size={14} />} loading={linkBusy || adoptBusy}>
              Connect desktop
            </Button>
          </div>
        </form>
      ) : null}

      {!status?.linked && !canManage ? (
        <div className="info-box">Only an administrator can link this desktop to a cloud workspace.</div>
      ) : null}

      <ConfirmDialog
        open={adoptOpen}
        title="Upload this local workspace?"
        message={
          <>
            This desktop has {(status?.localRecords ?? 0).toLocaleString("en-US")} local record
            {(status?.localRecords ?? 0) === 1 ? "" : "s"}. They will be uploaded to the cloud workspace and stay on
            this computer.{" "}
            {status?.adoptionPending
              ? "A previous upload did not finish. Confirming resumes it and skips records the cloud already received."
              : "The cloud workspace must be empty."}{" "}
            Other local users are not created in the cloud; their records are assigned to the API-key owner.
          </>
        }
        confirmLabel="Upload and connect"
        loading={adoptBusy}
        onCancel={() => {
          setAdoptOpen(false);
          setPendingLink(null);
        }}
        onConfirm={() => void connectPending()}
      />

      <ConfirmDialog
        open={useCloudTarget !== null}
        title="Use the cloud version?"
        message={
          useCloudTarget?.serverDeleted ? (
            <>
              This {useCloudTarget?.label.toLowerCase() ?? "record"} no longer exists in the cloud workspace. Choosing
              the cloud version removes the local copy from this computer. This cannot be undone.
            </>
          ) : (
            <>
              This discards the local change to this {useCloudTarget?.label.toLowerCase() ?? "record"} and replaces it
              with the copy from the cloud workspace. The local record is not deleted. This cannot be undone.
            </>
          )
        }
        confirmLabel="Use cloud version"
        loading={resolveBusy !== null}
        onCancel={() => setUseCloudTarget(null)}
        onConfirm={() => {
          if (useCloudTarget) void resolveConflict(useCloudTarget, "use-cloud");
        }}
      />

      <ConfirmDialog
        open={discardTarget !== null}
        title="Discard the local change?"
        message={
          <>
            This throws away the change saved on this computer for this{" "}
            {discardTarget?.label.toLowerCase() ?? "record"}. If the cloud has a copy, that copy replaces the local
            record; if the cloud never accepted it, the local record is removed. This cannot be undone.
          </>
        }
        confirmLabel="Discard my change"
        loading={resolveBusy !== null}
        onCancel={() => setDiscardTarget(null)}
        onConfirm={() => {
          if (discardTarget) void resolveConflict(discardTarget, "discard-local");
        }}
      />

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
