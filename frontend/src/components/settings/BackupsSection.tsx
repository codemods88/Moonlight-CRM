import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Copy,
  DatabaseBackup,
  Download,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge, Button, ConfirmDialog, ErrorState, Field, LoadingState, Modal, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDateTime, formatNumber } from "../../lib/format";

type BackupPolicy = {
  enabled: boolean;
  timezone: string;
  dailyEnabled: boolean;
  dailyHour: number;
  dailyRetention: number;
  weeklyEnabled: boolean;
  weeklyDay: number;
  weeklyRetention: number;
  monthlyEnabled: boolean;
  monthlyDay: number;
  monthlyRetention: number;
  copyToRemote: boolean;
  encrypt: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
};

type BackupRun = {
  id: string;
  trigger: string;
  status: string;
  filename: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  attachmentsIncluded: boolean;
  encrypted: boolean;
  verifiedAt: string | null;
  verificationError: string | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  prunedAt: string | null;
  canDownload: boolean;
  canDownloadAttachments: boolean;
  restoreCommand: string | null;
};

type BackupOverview = {
  policy: BackupPolicy;
  runs: BackupRun[];
  storage: { directory: string; remoteConfigured: boolean; encryptionConfigured: boolean };
  nextRuns: { daily: string | null; weekly: string | null; monthly: string | null };
};

const TIMEZONES = (() => {
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone");
    return supported?.length ? supported : ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  } catch {
    return ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  }
})();

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function statusTone(status: string): "success" | "danger" | "warning" | "neutral" {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "warning";
  return "neutral";
}

function scheduleLabel(run: BackupRun): string {
  if (run.trigger === "manual") return "Manual";
  return run.trigger.charAt(0).toUpperCase() + run.trigger.slice(1);
}

export function BackupsSection() {
  const toast = useToast();
  const overview = useApi<BackupOverview>("/settings/backups");
  const [draft, setDraft] = useState<BackupPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRun | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BackupRun | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (overview.data) setDraft(overview.data.policy);
  }, [overview.data]);

  const update = <K extends keyof BackupPolicy>(key: K, value: BackupPolicy[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await api.patch("/settings/backups/policy", draft);
      toast.success("Backup policy saved.");
      overview.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the backup policy.");
    } finally {
      setSaving(false);
    }
  };

  const runNow = async () => {
    setRunning(true);
    try {
      await api.post("/settings/backups/run", {});
      toast.success("Backup created and verified.");
      overview.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The backup did not complete.");
      overview.reload();
    } finally {
      setRunning(false);
    }
  };

  const verify = async (run: BackupRun) => {
    setBusyId(run.id);
    try {
      const result = await api.post<{ result: { ok: boolean; error: string | null } }>(
        `/settings/backups/${run.id}/verify`,
        {},
      );
      if (result.result.ok) toast.success("Backup verified.");
      else toast.error(result.result.error ?? "Backup verification failed.");
      overview.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not verify the backup.");
    } finally {
      setBusyId(null);
    }
  };

  const download = async (run: BackupRun, attachments = false) => {
    setBusyId(run.id);
    try {
      const filename = run.filename ?? `moonlight-backup-${run.id}`;
      await api.download(
        `/settings/backups/${run.id}/download${attachments ? "?file=attachments" : ""}`,
        attachments ? `${filename}-attachments` : filename,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not download the backup.");
    } finally {
      setBusyId(null);
    }
  };

  const copyRestoreCommand = async (run: BackupRun) => {
    if (!run.restoreCommand) return;
    try {
      await navigator.clipboard.writeText(run.restoreCommand);
      toast.success("Restore command copied. Run it on the API host with the API stopped.");
    } catch {
      toast.error("Copy failed. Select the command and copy it manually.");
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/settings/backups/${deleteTarget.id}`);
      toast.success("Backup deleted.");
      setDeleteTarget(null);
      overview.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the backup.");
    } finally {
      setDeleting(false);
    }
  };

  if (overview.loading && !overview.data) return <LoadingState label="Loading backups" />;
  if (overview.error || !overview.data) {
    return <ErrorState message={overview.error ?? "We couldn't load backup settings."} onRetry={overview.reload} />;
  }
  if (!draft) return <LoadingState label="Loading backups" />;

  const storage = overview.data.storage;
  const nextRuns = overview.data.nextRuns;

  return (
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="section-title">Database backups</h2>
            <p className="small muted">
              Instance-wide backups include every workspace. Only an instance Super Admin can manage them.
            </p>
          </div>
          <DatabaseBackup size={20} strokeWidth={1.75} style={{ color: "var(--orange)" }} />
        </div>

        <div className="info-box" style={{ marginBottom: 16 }}>
          <div className="strong">Current status</div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Last successful backup: {draft.lastSuccessAt ? formatDateTime(draft.lastSuccessAt) : "never"}.
            {draft.lastError ? ` Last error: ${draft.lastError}` : ""}
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Storage: {storage.directory}. {storage.remoteConfigured ? "Offsite copy is configured." : "No offsite destination is configured."}
            {storage.encryptionConfigured ? " Encryption key is configured." : " No encryption key is configured."}
          </div>
          {(nextRuns.daily || nextRuns.weekly || nextRuns.monthly) && draft.enabled ? (
            <div className="small muted" style={{ marginTop: 4 }}>
              Next runs: {nextRuns.daily ?? "daily off"} · {nextRuns.weekly ?? "weekly off"} · {nextRuns.monthly ?? "monthly off"}
            </div>
          ) : null}
        </div>

        <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
          <Button variant="primary" icon={<Play size={14} />} loading={running} onClick={() => void runNow()}>
            Back up now
          </Button>
          <Button variant="outline" icon={<RefreshCw size={14} />} loading={overview.loading} onClick={() => overview.reload()}>
            Refresh
          </Button>
          <Badge tone={draft.enabled ? "success" : "warning"}>{draft.enabled ? "Scheduled backups on" : "Scheduled backups off"}</Badge>
        </div>

        <div className="form-grid">
          <Field label="Scheduled backups" hint="The scheduler runs in the API process and uses a database lease.">
            <Select value={draft.enabled ? "on" : "off"} onChange={(event) => update("enabled", event.target.value === "on")}>
              <option value="off">Off</option>
              <option value="on">On</option>
            </Select>
          </Field>
          <Field label="Timezone" hint="All schedule times use this timezone.">
            <Select value={draft.timezone} onChange={(event) => update("timezone", event.target.value)}>
              {(TIMEZONES.includes(draft.timezone) ? TIMEZONES : [draft.timezone, ...TIMEZONES]).map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Schedule hour" hint="Local hour, 0–23. Daily, weekly and monthly runs use this hour.">
            <TextInput
              type="number"
              min={0}
              max={23}
              value={draft.dailyHour}
              onChange={(event) => update("dailyHour", Number(event.target.value))}
            />
          </Field>
          <Field label="Encrypt backups" hint={storage.encryptionConfigured ? "AES-256-GCM using BACKUP_ENCRYPTION_KEY." : "Set BACKUP_ENCRYPTION_KEY on the API host first."}>
            <Select value={draft.encrypt ? "on" : "off"} onChange={(event) => update("encrypt", event.target.value === "on")}>
              <option value="off">Off</option>
              <option value="on" disabled={!storage.encryptionConfigured}>On</option>
            </Select>
          </Field>
          <Field label="Offsite copy" hint={storage.remoteConfigured ? "Copies each verified backup to BACKUP_REMOTE_DIR." : "Set BACKUP_REMOTE_DIR to a mounted offsite/remote path first."}>
            <Select value={draft.copyToRemote ? "on" : "off"} onChange={(event) => update("copyToRemote", event.target.value === "on")}>
              <option value="off">Off</option>
              <option value="on" disabled={!storage.remoteConfigured}>On</option>
            </Select>
          </Field>
        </div>

        <div className="stack gap-12" style={{ marginTop: 16 }}>
          <div className="settings-card" style={{ boxShadow: "none", padding: 12 }}>
            <label className="inline" style={{ gap: 8 }}>
              <input type="checkbox" className="checkbox" checked={draft.dailyEnabled} onChange={(event) => update("dailyEnabled", event.target.checked)} />
              <span className="strong">Daily backups</span>
            </label>
            <div className="inline" style={{ gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <Field label="Keep">
                <TextInput type="number" min={1} max={365} value={draft.dailyRetention} onChange={(event) => update("dailyRetention", Number(event.target.value))} />
              </Field>
              <span className="small muted" style={{ alignSelf: "end", paddingBottom: 9 }}>backups</span>
            </div>
          </div>

          <div className="settings-card" style={{ boxShadow: "none", padding: 12 }}>
            <label className="inline" style={{ gap: 8 }}>
              <input type="checkbox" className="checkbox" checked={draft.weeklyEnabled} onChange={(event) => update("weeklyEnabled", event.target.checked)} />
              <span className="strong">Weekly backups</span>
            </label>
            <div className="inline" style={{ gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <Field label="Day">
                <Select value={draft.weeklyDay} onChange={(event) => update("weeklyDay", Number(event.target.value))}>
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={index}>{day}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Keep">
                <TextInput type="number" min={1} max={365} value={draft.weeklyRetention} onChange={(event) => update("weeklyRetention", Number(event.target.value))} />
              </Field>
              <span className="small muted" style={{ alignSelf: "end", paddingBottom: 9 }}>backups</span>
            </div>
          </div>

          <div className="settings-card" style={{ boxShadow: "none", padding: 12 }}>
            <label className="inline" style={{ gap: 8 }}>
              <input type="checkbox" className="checkbox" checked={draft.monthlyEnabled} onChange={(event) => update("monthlyEnabled", event.target.checked)} />
              <span className="strong">Monthly backups</span>
            </label>
            <div className="inline" style={{ gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <Field label="Day of month">
                <TextInput type="number" min={1} max={28} value={draft.monthlyDay} onChange={(event) => update("monthlyDay", Number(event.target.value))} />
              </Field>
              <Field label="Keep">
                <TextInput type="number" min={1} max={365} value={draft.monthlyRetention} onChange={(event) => update("monthlyRetention", Number(event.target.value))} />
              </Field>
              <span className="small muted" style={{ alignSelf: "end", paddingBottom: 9 }}>backups</span>
            </div>
          </div>
        </div>

        <div className="inline" style={{ gap: 8, marginTop: 16 }}>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save backup policy
          </Button>
        </div>
      </div>

      <div className="settings-card">
        <div className="row-between" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="section-title">Backup history</h2>
            <p className="small muted">Retention prunes only successful scheduled backups. Manual backups stay until deleted.</p>
          </div>
        </div>

        {!overview.data.runs.length ? <div className="small muted">No backups yet. Use “Back up now” to create one.</div> : null}
        {overview.data.runs.map((run) => (
          <div className="recent-activity" key={run.id} style={{ alignItems: "flex-start", gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="inline" style={{ gap: 6, flexWrap: "wrap" }}>
                <Badge tone={statusTone(run.status)}>{run.status}</Badge>
                <span className="strong">{scheduleLabel(run)}</span>
                {run.encrypted ? <Badge tone="info">Encrypted</Badge> : null}
                {run.attachmentsIncluded ? <Badge tone="outline">Attachments</Badge> : null}
                {run.verifiedAt ? <Badge tone="success"><ShieldCheck size={11} /> Verified</Badge> : null}
              </div>
              <div className="small muted" style={{ marginTop: 4 }}>
                {formatDateTime(run.startedAt)}
                {run.sizeBytes ? ` · ${formatNumber(Math.round(run.sizeBytes / 1024))} KB` : ""}
                {run.filename ? ` · ${run.filename}` : ""}
              </div>
              {run.error ? <div className="danger-box" style={{ marginTop: 6 }}>{run.error}</div> : null}
              {run.sha256 ? <div className="tiny muted" style={{ marginTop: 4, overflowWrap: "anywhere" }}>SHA-256 {run.sha256}</div> : null}
            </div>
            <div className="inline" style={{ gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
              {run.canDownload ? (
                <Button size="sm" variant="ghost" icon={<ShieldCheck size={14} />} loading={busyId === run.id} onClick={() => void verify(run)}>
                  Verify
                </Button>
              ) : null}
              {run.canDownload ? (
                <Button size="sm" variant="ghost" icon={<Download size={14} />} loading={busyId === run.id} onClick={() => void download(run)}>
                  Download
                </Button>
              ) : null}
              {run.canDownloadAttachments ? (
                <Button size="sm" variant="ghost" icon={<Download size={14} />} loading={busyId === run.id} onClick={() => void download(run, true)}>
                  Attachments
                </Button>
              ) : null}
              {run.restoreCommand ? (
                <Button size="sm" variant="ghost" icon={<AlertTriangle size={14} />} onClick={() => setRestoreTarget(run)}>
                  Restore
                </Button>
              ) : null}
              {run.status !== "running" && run.status !== "deleted" ? (
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setDeleteTarget(run)}>
                  Delete
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="info-box">
        <div className="strong">Restore safety</div>
        <div className="small muted" style={{ marginTop: 4 }}>
          A destructive restore is not run from the web process. Stop the API, run the generated restore command on the host,
          then start the API again. Restore keeps a pre-restore safety copy. Keep <code>BETTER_AUTH_SECRET</code> and{" "}
          <code>MAILBOX_ENCRYPTION_KEY</code> outside the backup because the database needs them to read encrypted mail credentials.
        </div>
      </div>

      <Modal
        open={Boolean(restoreTarget)}
        title="Restore this backup?"
        onClose={() => setRestoreTarget(null)}
      >
        <div className="stack gap-12">
          <div className="danger-box">
            This replaces the live database for every workspace. Stop the API first. The restore command creates a safety copy
            and requires <code>--force</code>. If attachments were included, set <code>MAILBOX_ATTACHMENT_DIR</code> or add{" "}
            <code>--attachments-dir</code>; restore auto-discovers the archive.
          </div>
          <div className="info-box" style={{ overflowWrap: "anywhere" }}>
            <code>{restoreTarget?.restoreCommand}</code>
          </div>
          <div className="inline" style={{ gap: 8 }}>
            <Button variant="primary" icon={<Copy size={14} />} onClick={() => restoreTarget && void copyRestoreCommand(restoreTarget)}>
              Copy command
            </Button>
            <Button variant="outline" onClick={() => setRestoreTarget(null)}>
              Close
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this backup?"
        message="The database file and any attachment archive are removed from this host and the configured offsite copy. This cannot be undone."
        confirmLabel="Delete backup"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
