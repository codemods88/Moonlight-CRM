import { useState } from "react";
import { Mail, Plus, RefreshCw, Send, ShieldCheck, Trash2, Users } from "lucide-react";
import { Badge, Button, ConfirmDialog, ErrorState, Field, LoadingState, Modal, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDateTime } from "../../lib/format";

type MailboxAccessLevel = "view" | "reply" | "manage";

type AccessHistoryRow = {
  id: string;
  action: string;
  summary: string;
  actorId: string | null;
  createdAt: string;
};

type Mailbox = {
  id: string;
  name: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  authType: "password" | "oauth";
  oauthProvider: string | null;
  oauthConnected: boolean;
  signature: string | null;
  aliases: string[];
  sentFolder: string;
  draftsFolder: string;
  syncSent: boolean;
  syncDrafts: boolean;
  syncReadState: boolean;
  maxPerHour: number | null;
  maxPerDay: number | null;
  backfillDays: number | null;
  spamThreshold: number;
  spamBlocklist: string[];
  routingStrategy: "none" | "round_robin" | "team";
  routingTeamId: string | null;
  slaFirstResponseMinutes: number | null;
  slaNextResponseMinutes: number | null;
  timezone: string;
  businessHours: { days: number[]; start: string; end: string } | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
  enabled: boolean;
  isDefault: boolean;
  syncEnabled: boolean;
  ignoreAutoReplies: boolean;
  hasPassword: boolean;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  deliverabilityReport:
    | { spf?: { ok: boolean; detail: string }; dmarc?: { ok: boolean; detail: string }; dkim?: { detail: string } }
    | null;
  deliverabilityCheckedAt: string | null;
  access: {
    userId: string;
    accessLevel: MailboxAccessLevel;
    expiresAt: string | null;
    muteNotifications: boolean;
    user: { id: string; name: string; email: string; role: string };
  }[];
  teamAccess: {
    teamId: string;
    accessLevel: MailboxAccessLevel;
    expiresAt: string | null;
    team: { id: string; name: string };
  }[];
  createdAt: string;
  updatedAt: string;
};

type MailboxesResponse = {
  mailboxes: Mailbox[];
  sendMode: "approval" | "automatic";
  defaultAccessLevel: "none" | MailboxAccessLevel;
  retentionDays: number | null;
  dlpRules: { label: string; pattern: string; action: "block" | "warn" }[];
  teams: { id: string; name: string }[];
  oauthProviders: { provider: string; label: string }[];
  storage: "filesystem" | "database";
};

type Health = {
  id: string;
  status: "healthy" | "attention" | "disabled";
  staleSync: boolean;
  conversations: number;
  outbox: { queued: number; sending: number; failed: number; retryable: number; sentToday: number };
  slaBreaches: number;
  folders: { name: string; kind: string; lastSyncAt: string | null; lastSyncError: string | null }[];
};

type AccessUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  team: { id: string; name: string } | null;
  accessLevel: MailboxAccessLevel | null;
  expiresAt: string | null;
  muteNotifications: boolean;
};

type AccessTeam = { id: string; name: string; accessLevel: MailboxAccessLevel | null; expiresAt: string | null };

type MailboxAccessResponse = {
  mailbox: { id: string; name: string; email: string };
  users: AccessUser[];
  teams: AccessTeam[];
};

type Suppression = {
  id: string;
  email: string;
  reason: string;
  scope: string;
  detail: string | null;
  createdAt: string;
};

type QuarantinedMessage = {
  id: string;
  subject: string | null;
  body: string;
  fromEmail: string | null;
  spamScore: number;
  spamDetail: string | null;
  createdAt: string;
  legalHold: boolean;
  conversation: {
    id: string;
    subject: string;
    status: string;
    legalHold: boolean;
    mailboxId: string | null;
    mailbox: { id: string; name: string; email: string } | null;
    contact: { id: string; firstName: string; lastName: string; email: string | null } | null;
  };
};

type QuarantinedAttachment = {
  id: string;
  kind: "message" | "outbox";
  filename: string;
  contentType: string;
  size: number;
  scanStatus: string;
  scanDetail: string | null;
  createdAt: string;
  mailboxEmail: string | null;
  subject: string | null;
};

type MailboxForm = {
  name: string;
  email: string;
  fromName: string;
  replyTo: string;
  username: string;
  password: string;
  authType: "password" | "oauth";
  oauthProvider: string;
  signature: string;
  aliases: string;
  sentFolder: string;
  draftsFolder: string;
  syncSent: boolean;
  syncDrafts: boolean;
  syncReadState: boolean;
  maxPerHour: string;
  maxPerDay: string;
  backfillDays: string;
  spamThreshold: string;
  spamBlocklist: string;
  routingStrategy: "none" | "round_robin" | "team";
  routingTeamId: string;
  slaFirstResponseMinutes: string;
  slaNextResponseMinutes: string;
  timezone: string;
  businessHoursEnabled: boolean;
  businessDays: string;
  businessStart: string;
  businessEnd: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
  enabled: boolean;
  isDefault: boolean;
  syncEnabled: boolean;
  ignoreAutoReplies: boolean;
};

const EMPTY_FORM: MailboxForm = {
  name: "",
  email: "",
  fromName: "",
  replyTo: "",
  username: "",
  password: "",
  authType: "password",
  oauthProvider: "google",
  signature: "",
  aliases: "",
  sentFolder: "Sent",
  draftsFolder: "Drafts",
  syncSent: true,
  syncDrafts: true,
  syncReadState: true,
  maxPerHour: "",
  maxPerDay: "",
  backfillDays: "",
  spamThreshold: "6",
  spamBlocklist: "",
  routingStrategy: "none",
  routingTeamId: "",
  slaFirstResponseMinutes: "",
  slaNextResponseMinutes: "",
  timezone: "UTC",
  businessHoursEnabled: false,
  businessDays: "1,2,3,4,5",
  businessStart: "09:00",
  businessEnd: "17:00",
  smtpHost: "",
  smtpPort: 587,
  smtpSecure: false,
  imapHost: "",
  imapPort: 993,
  imapSecure: true,
  folder: "INBOX",
  enabled: true,
  isDefault: false,
  syncEnabled: true,
  ignoreAutoReplies: true,
};

function formFor(mailbox: Mailbox): MailboxForm {
  return {
    name: mailbox.name,
    email: mailbox.email,
    fromName: mailbox.fromName,
    replyTo: mailbox.replyTo ?? "",
    username: mailbox.username,
    password: "",
    authType: mailbox.authType,
    oauthProvider: mailbox.oauthProvider ?? "google",
    signature: mailbox.signature ?? "",
    aliases: mailbox.aliases.join(", "),
    sentFolder: mailbox.sentFolder,
    draftsFolder: mailbox.draftsFolder,
    syncSent: mailbox.syncSent,
    syncDrafts: mailbox.syncDrafts,
    syncReadState: mailbox.syncReadState,
    maxPerHour: mailbox.maxPerHour ? String(mailbox.maxPerHour) : "",
    maxPerDay: mailbox.maxPerDay ? String(mailbox.maxPerDay) : "",
    backfillDays: mailbox.backfillDays ? String(mailbox.backfillDays) : "",
    spamThreshold: String(mailbox.spamThreshold ?? 6),
    spamBlocklist: (mailbox.spamBlocklist ?? []).join("\n"),
    routingStrategy: mailbox.routingStrategy,
    routingTeamId: mailbox.routingTeamId ?? "",
    slaFirstResponseMinutes: mailbox.slaFirstResponseMinutes ? String(mailbox.slaFirstResponseMinutes) : "",
    slaNextResponseMinutes: mailbox.slaNextResponseMinutes ? String(mailbox.slaNextResponseMinutes) : "",
    timezone: mailbox.timezone ?? "UTC",
    businessHoursEnabled: Boolean(mailbox.businessHours),
    businessDays: mailbox.businessHours?.days?.join(",") ?? "1,2,3,4,5",
    businessStart: mailbox.businessHours?.start ?? "09:00",
    businessEnd: mailbox.businessHours?.end ?? "17:00",
    smtpHost: mailbox.smtpHost,
    smtpPort: mailbox.smtpPort,
    smtpSecure: mailbox.smtpSecure,
    imapHost: mailbox.imapHost,
    imapPort: mailbox.imapPort,
    imapSecure: mailbox.imapSecure,
    folder: mailbox.folder,
    enabled: mailbox.enabled,
    isDefault: mailbox.isDefault,
    syncEnabled: mailbox.syncEnabled,
    ignoreAutoReplies: mailbox.ignoreAutoReplies,
  };
}

function CheckOption({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <label className="inline" style={{ gap: 7, cursor: "pointer" }}>
      <input type="checkbox" className="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="small">{label}</span>
    </label>
  );
}

function dlpToText(rules: { label: string; pattern: string; action: string }[]): string {
  return rules.map((rule) => `${rule.label} | ${rule.pattern} | ${rule.action}`).join("\n");
}

function parseDlp(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, pattern, action] = line.split("|").map((part) => part.trim());
      return { label, pattern, action: action === "block" ? "block" : "warn" };
    })
    .filter((rule) => rule.label && rule.pattern);
}

export function MailboxesSection() {
  const { entitlements } = useAuth();
  const canUseMailOperations = entitlements.includes("mail.operations");
  const mailboxData = useApi<MailboxesResponse>("/mailboxes");
  const health = useApi<{ mailboxes: Health[] }>(canUseMailOperations ? "/mailboxes/health" : null);
  const suppressions = useApi<{ suppressions: Suppression[] }>(
    canUseMailOperations ? "/mailboxes/suppressions" : null,
  );
  const quarantine = useApi<{ attachments: QuarantinedAttachment[] }>(
    canUseMailOperations ? "/attachment-quarantine" : null,
  );
  const spamQuarantine = useApi<{ messages: QuarantinedMessage[] }>(
    canUseMailOperations ? "/mailbox-quarantine" : null,
  );
  const oauth = useApi<{
    providers: { provider: string; label: string; configured: boolean; clientId: string | null; tenantId: string | null }[];
    redirectUri: string | null;
  }>("/mailboxes/oauth");
  const toast = useToast();
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const [form, setForm] = useState<MailboxForm>(EMPTY_FORM);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Mailbox | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [accessTarget, setAccessTarget] = useState<Mailbox | null>(null);
  const [accessUsers, setAccessUsers] = useState<AccessUser[]>([]);
  const [accessTeams, setAccessTeams] = useState<AccessTeam[]>([]);
  const [accessDraft, setAccessDraft] = useState<Record<string, MailboxAccessLevel | "none">>({});
  const [accessExpiry, setAccessExpiry] = useState<Record<string, string>>({});
  const [teamDraft, setTeamDraft] = useState<Record<string, MailboxAccessLevel | "none">>({});
  const [teamExpiry, setTeamExpiry] = useState<Record<string, string>>({});
  const [historyTarget, setHistoryTarget] = useState<Mailbox | null>(null);
  const [historyRows, setHistoryRows] = useState<AccessHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);
  const [defaultAccess, setDefaultAccess] = useState<string | null>(null);
  const [retention, setRetention] = useState<string | null>(null);
  const [dlpText, setDlpText] = useState<string | null>(null);
  const [oauthApp, setOauthApp] = useState({ provider: "google", clientId: "", clientSecret: "", tenantId: "" });
  const [oauthSaving, setOauthSaving] = useState(false);

  const healthById = new Map((health.data?.mailboxes ?? []).map((row) => [row.id, row]));

  const update = <K extends keyof MailboxForm>(key: K, value: MailboxForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const openNew = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setOpen(true);
  };

  const openEdit = (mailbox: Mailbox) => {
    setEditing(mailbox);
    setForm(formFor(mailbox));
    setOpen(true);
  };

  const save = async () => {
    if (!editing && form.authType === "password" && !form.password) {
      toast.error("Enter the mailbox password.");
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        ...form,
        replyTo: form.replyTo || null,
        password: form.password || undefined,
        aliases: form.aliases || null,
        backfillDays: form.backfillDays || null,
      };
      for (const key of [
        "routingStrategy",
        "routingTeamId",
        "slaFirstResponseMinutes",
        "slaNextResponseMinutes",
        "maxPerHour",
        "maxPerDay",
        "businessHours",
        "businessHoursEnabled",
        "businessDays",
        "businessStart",
        "businessEnd",
        "timezone",
        "spamThreshold",
        "spamBlocklist",
      ]) {
        delete payload[key];
      }
      if (canUseMailOperations) {
        Object.assign(payload, {
          routingStrategy: form.routingStrategy,
          routingTeamId: form.routingTeamId || null,
          maxPerHour: form.maxPerHour || null,
          maxPerDay: form.maxPerDay || null,
          spamThreshold: form.spamThreshold || 6,
          spamBlocklist: form.spamBlocklist
            .split(/[\n,]+/)
            .map((entry) => entry.trim())
            .filter(Boolean),
          slaFirstResponseMinutes: form.slaFirstResponseMinutes || null,
          slaNextResponseMinutes: form.slaNextResponseMinutes || null,
          timezone: form.timezone || "UTC",
          businessHours: form.businessHoursEnabled
            ? {
                days: form.businessDays
                  .split(",")
                  .map((day) => Number(day.trim()))
                  .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
                start: form.businessStart,
                end: form.businessEnd,
              }
            : null,
        });
      }
      if (editing) await api.patch(`/mailboxes/${editing.id}`, payload);
      else await api.post("/mailboxes", payload);
      toast.success(editing ? "Mailbox updated. Test it after saving." : "Mailbox added. Test the connection next.");
      setOpen(false);
      mailboxData.reload();
      if (canUseMailOperations) health.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the mailbox.");
    } finally {
      setSaving(false);
    }
  };

  const exportMailbox = async (mailbox: Mailbox) => {
    setExportingId(mailbox.id);
    try {
      await api.download(`/mailboxes/${mailbox.id}/export`, `${mailbox.email.replace(/[^a-z0-9._-]+/gi, "-")}-export.zip`);
      toast.success(`Export started for ${mailbox.email}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not export the mailbox.");
    } finally {
      setExportingId(null);
    }
  };

  const reviewSpam = async (message: QuarantinedMessage, action: "release" | "delete") => {
    try {
      if (action === "release") await api.post(`/mailbox-quarantine/${message.id}/release`, {});
      else await api.del(`/mailbox-quarantine/${message.id}`);
      toast.success(action === "release" ? "Message released to the inbox." : "Quarantined message deleted.");
      spamQuarantine.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the quarantined message.");
    }
  };

  const test = async (mailbox: Mailbox) => {
    setTestingId(mailbox.id);
    try {
      await api.post(`/mailboxes/${mailbox.id}/test`, {});
      toast.success(`SMTP and IMAP connections work for ${mailbox.email}.`);
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The mailbox connection failed.");
    } finally {
      setTestingId(null);
    }
  };

  const sync = async (mailbox: Mailbox) => {
    setSyncingId(mailbox.id);
    try {
      const result = await api.post<{ imported: number; skipped: number; errors: number }>(`/mailboxes/${mailbox.id}/sync`, {});
      toast.success(`Sync complete: ${result.imported} imported, ${result.skipped} skipped.`);
      mailboxData.reload();
      if (canUseMailOperations) health.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sync the mailbox.");
    } finally {
      setSyncingId(null);
    }
  };

  const checkDeliverability = async (mailbox: Mailbox) => {
    setCheckingId(mailbox.id);
    try {
      await api.post(`/mailboxes/${mailbox.id}/deliverability`, {});
      toast.success("Deliverability check complete.");
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not check deliverability.");
    } finally {
      setCheckingId(null);
    }
  };

  const connectOAuth = async (mailbox: Mailbox) => {
    try {
      const provider = mailbox.oauthProvider ?? form.oauthProvider ?? "google";
      const result = await api.get<{ url: string }>(`/mailboxes/${mailbox.id}/oauth/start?provider=${provider}`);
      window.location.href = result.url;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start the mailbox sign-in.");
    }
  };

  const disconnectOAuth = async (mailbox: Mailbox) => {
    try {
      await api.post(`/mailboxes/${mailbox.id}/oauth/disconnect`, {});
      toast.success("OAuth disconnected. Add a password before sending.");
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not disconnect OAuth.");
    }
  };

  const saveOauthApp = async () => {
    setOauthSaving(true);
    try {
      await api.put(`/mailboxes/oauth/${oauthApp.provider}`, {
        clientId: oauthApp.clientId,
        clientSecret: oauthApp.clientSecret || undefined,
        tenantId: oauthApp.tenantId || null,
      });
      toast.success(`${oauthApp.provider === "google" ? "Google" : "Microsoft"} OAuth app saved.`);
      setOauthApp({ ...oauthApp, clientSecret: "" });
      oauth.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the OAuth app.");
    } finally {
      setOauthSaving(false);
    }
  };

  const openAccess = async (mailbox: Mailbox) => {
    setAccessTarget(mailbox);
    setAccessLoading(true);
    setAccessUsers([]);
    setAccessTeams([]);
    setAccessDraft({});
    setTeamDraft({});
    setAccessExpiry({});
    setTeamExpiry({});
    try {
      const result = await api.get<MailboxAccessResponse>(`/mailboxes/${mailbox.id}/access`);
      setAccessUsers(result.users);
      setAccessTeams(result.teams);
      setAccessDraft(
        Object.fromEntries(result.users.map((user) => [user.id, user.accessLevel ?? "none"])) as Record<
          string,
          MailboxAccessLevel | "none"
        >,
      );
      setTeamDraft(
        Object.fromEntries(result.teams.map((team) => [team.id, team.accessLevel ?? "none"])) as Record<
          string,
          MailboxAccessLevel | "none"
        >,
      );
      setAccessExpiry(
        Object.fromEntries(
          result.users.filter((user) => user.expiresAt).map((user) => [user.id, user.expiresAt?.slice(0, 10) ?? ""]),
        ),
      );
      setTeamExpiry(
        Object.fromEntries(
          result.teams.filter((team) => team.expiresAt).map((team) => [team.id, team.expiresAt?.slice(0, 10) ?? ""]),
        ),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load mailbox access.");
      setAccessTarget(null);
    } finally {
      setAccessLoading(false);
    }
  };

  const openHistory = async (mailbox: Mailbox) => {
    setHistoryTarget(mailbox);
    setHistoryRows([]);
    setHistoryLoading(true);
    try {
      const result = await api.get<{ history: AccessHistoryRow[] }>(`/mailboxes/${mailbox.id}/access/history`);
      setHistoryRows(result.history);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load access history.");
      setHistoryTarget(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  const saveAccess = async () => {
    if (!accessTarget) return;
    setAccessSaving(true);
    try {
      const users = Object.entries(accessDraft)
        .filter(([, level]) => level !== "none")
        .map(([userId, accessLevel]) => ({
          userId,
          accessLevel,
          expiresAt: accessExpiry[userId] || null,
        }));
      const teams = Object.entries(teamDraft)
        .filter(([, level]) => level !== "none")
        .map(([teamId, accessLevel]) => ({ teamId, accessLevel, expiresAt: teamExpiry[teamId] || null }));
      await api.put(`/mailboxes/${accessTarget.id}/access`, { users, teams });
      toast.success(`Access updated for ${accessTarget.email}.`);
      setAccessTarget(null);
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update mailbox access.");
    } finally {
      setAccessSaving(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/mailboxes/${deleteTarget.id}`);
      toast.success("Mailbox removed.");
      setDeleteTarget(null);
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the mailbox.");
    } finally {
      setDeleting(false);
    }
  };

  const saveSettings = async (payload: Record<string, unknown>, message: string) => {
    try {
      await api.patch("/mailboxes/settings", payload);
      toast.success(message);
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update mailbox settings.");
    }
  };

  const setSendMode = (sendMode: "approval" | "automatic") =>
    void saveSettings(
      { sendMode },
      sendMode === "automatic" ? "Outbound email will send automatically." : "Outbound email now needs approval.",
    );

  const reviewQuarantined = async (row: QuarantinedAttachment, action: "release" | "reject") => {
    try {
      await api.post(`/attachment-quarantine/${row.kind}/${row.id}/${action}`, {});
      toast.success(
        action === "release"
          ? `${row.filename} passed the rescan and was released.`
          : `${row.filename} was deleted.`,
      );
      quarantine.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not review that attachment.");
    }
  };

  const removeSuppression = async (row: Suppression) => {
    try {
      await api.del(`/mailboxes/suppressions/${row.id}`);
      toast.success(`${row.email} can receive sequence email again.`);
      suppressions.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove the suppression.");
    }
  };

  const activeDefaultAccess = defaultAccess ?? mailboxData.data?.defaultAccessLevel ?? "none";
  const activeRetention = retention ?? (mailboxData.data?.retentionDays ? String(mailboxData.data.retentionDays) : "");
  const activeDlp = dlpText ?? dlpToText(mailboxData.data?.dlpRules ?? []);

  return (
    <div className="stack gap-16">
      {!canUseMailOperations ? (
        <div className="info-box">
          Mail Operations — routing, SLA, sequences, retention, quarantine and mailbox exports — require the Growth
          plan. Basic mailbox connect, read, reply and send remain available on Core.
        </div>
      ) : null}

      <div className="settings-card">
        <div className="row-between">
          <div>
            <h2 className="section-title">Mailboxes</h2>
            <p className="small muted">
              Shared IMAP/SMTP mailboxes for this workspace. Only a Super Admin can view or change credentials.
            </p>
          </div>
          <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={openNew}>
            Add mailbox
          </Button>
        </div>

        <div className="detail-grid" style={{ marginTop: 16 }}>
          <div>
            <div className="detail-item-label">Outbound approval</div>
            <Select
              value={mailboxData.data?.sendMode ?? "approval"}
              onChange={(event) => setSendMode(event.target.value as "approval" | "automatic")}
              style={{ marginTop: 6 }}
              aria-label="Mailbox sending mode"
            >
              <option value="approval">Queue until an admin sends</option>
              <option value="automatic">Send automatically</option>
            </Select>
          </div>
          {canUseMailOperations ? (
            <>
              <div>
                <div className="detail-item-label">Default access for new mailboxes</div>
                <Select
                  value={activeDefaultAccess}
                  onChange={(event) => {
                    setDefaultAccess(event.target.value);
                    void saveSettings({ defaultAccessLevel: event.target.value }, "Default mailbox access updated.");
                  }}
                  style={{ marginTop: 6 }}
                  aria-label="Default mailbox access"
                >
                  <option value="none">Super Admin only</option>
                  <option value="view">View only</option>
                  <option value="reply">Reply &amp; send</option>
                  <option value="manage">Manage inbox</option>
                </Select>
              </div>
              <div>
                <div className="detail-item-label">Message retention (days)</div>
                <TextInput
                  type="number"
                  min={1}
                  max={3650}
                  value={activeRetention}
                  placeholder="Keep forever"
                  onChange={(event) => setRetention(event.target.value)}
                  onBlur={() =>
                    void saveSettings(
                      { retentionDays: activeRetention || null },
                      activeRetention ? `Mail is retained for ${activeRetention} days.` : "Mail is kept until deleted.",
                    )
                  }
                  style={{ marginTop: 6 }}
                />
              </div>
            </>
          ) : null}
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>
          Automatic mode sends sequence and inbox email immediately. Approval mode keeps every message in the Email
          outbox until someone with reply access sends it.
          {canUseMailOperations ? " Messages under legal hold are never removed by retention." : null}
        </p>
      </div>

      {canUseMailOperations ? (
        <div className="settings-card">
          <div className="row-between">
            <div>
              <h3 className="section-title" style={{ fontSize: 16 }}>Data-loss rules</h3>
            <p className="small muted">One rule per line: label | regular expression | block or warn.</p>
          </div>
        </div>
        <textarea
          className="textarea"
          value={activeDlp}
          onChange={(event) => setDlpText(event.target.value)}
          placeholder={"Customer card | \\b\\d{13,16}\\b | block"}
          style={{ minHeight: 80, marginTop: 10 }}
          aria-label="Data-loss rules"
        />
          <div className="inline" style={{ marginTop: 8 }}>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void saveSettings({ dlpRules: parseDlp(activeDlp) }, "Data-loss rules saved.");
                setDlpText(null);
              }}
            >
              Save rules
            </Button>
          </div>
        </div>
      ) : null}

      <div className="settings-card">
        <h3 className="section-title" style={{ fontSize: 16 }}>OAuth applications</h3>
        <p className="small muted">
          Register one application per provider, then connect each mailbox from its Edit dialog. Redirect URI:{" "}
          <code>{oauth.data?.redirectUri ?? "Set APP_ORIGIN to enable OAuth"}</code>
        </p>
        <div className="inline wrap" style={{ gap: 8, marginTop: 10 }}>
          {(oauth.data?.providers ?? []).map((provider) => (
            <Badge key={provider.provider} tone={provider.configured ? "success" : "outline"}>
              {provider.label}: {provider.configured ? "configured" : "not configured"}
            </Badge>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "160px 1fr 1fr 1fr auto", gap: 8, marginTop: 12 }}>
          <Select
            value={oauthApp.provider}
            onChange={(event) => setOauthApp({ ...oauthApp, provider: event.target.value })}
            aria-label="OAuth provider"
          >
            {(oauth.data?.providers ?? [{ provider: "google", label: "Google" }]).map((provider) => (
              <option key={provider.provider} value={provider.provider}>
                {provider.label}
              </option>
            ))}
          </Select>
          <TextInput
            placeholder="Client ID"
            value={oauthApp.clientId}
            onChange={(event) => setOauthApp({ ...oauthApp, clientId: event.target.value })}
          />
          <TextInput
            placeholder="Client secret (leave blank to keep)"
            type="password"
            value={oauthApp.clientSecret}
            onChange={(event) => setOauthApp({ ...oauthApp, clientSecret: event.target.value })}
          />
          <TextInput
            placeholder="Tenant (Microsoft only)"
            value={oauthApp.tenantId}
            onChange={(event) => setOauthApp({ ...oauthApp, tenantId: event.target.value })}
          />
          <Button size="sm" variant="outline" loading={oauthSaving} onClick={() => void saveOauthApp()}>
            Save app
          </Button>
        </div>
      </div>

      {mailboxData.loading ? <LoadingState label="Loading mailboxes" /> : null}
      {mailboxData.error ? <ErrorState message={mailboxData.error} onRetry={mailboxData.reload} /> : null}

      {mailboxData.data?.mailboxes.length ? (
        <div className="stack gap-12">
          {mailboxData.data.mailboxes.map((mailbox) => {
            const status = healthById.get(mailbox.id);
            return (
              <div className="settings-card" key={mailbox.id}>
                <div className="row-between" style={{ gap: 12, alignItems: "flex-start" }}>
                  <div className="inline" style={{ gap: 10, alignItems: "flex-start" }}>
                    <div
                      style={{
                        display: "grid",
                        placeItems: "center",
                        width: 30,
                        height: 30,
                        borderRadius: 6,
                        background: "var(--tertiary)",
                        color: "var(--teal)",
                      }}
                    >
                      <Mail size={16} />
                    </div>
                    <div>
                      <div className="strong">
                        {mailbox.name} {mailbox.isDefault ? <Badge tone="info">Default</Badge> : null}
                      </div>
                      <div className="small muted">
                        {mailbox.fromName} &lt;{mailbox.email}&gt;
                      </div>
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        SMTP {mailbox.smtpHost}:{mailbox.smtpPort} · IMAP {mailbox.imapHost}:{mailbox.imapPort} ·{" "}
                        {mailbox.folder}
                        {mailbox.syncSent ? ` · Sent: ${mailbox.sentFolder}` : ""}
                      </div>
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        {mailbox.lastSyncAt ? `Last sync ${formatDateTime(mailbox.lastSyncAt)}` : "Not synced yet"}
                        {mailbox.lastSyncError ? ` · ${mailbox.lastSyncError}` : ""}
                      </div>
                      {canUseMailOperations ? (
                        <div className="inline wrap" style={{ gap: 4, marginTop: 8 }}>
                          {mailbox.access.length ? (
                          mailbox.access.slice(0, 4).map((entry) => (
                            <Badge key={entry.userId} tone="outline" title={entry.user.email}>
                              {entry.user.name} · {entry.accessLevel}
                              {entry.expiresAt ? " · expiring" : ""}
                            </Badge>
                          ))
                        ) : (
                          <Badge tone="warning">Only Super Admin</Badge>
                        )}
                        {mailbox.teamAccess.map((entry) => (
                          <Badge key={entry.teamId} tone="outline">
                            Team {entry.team.name} · {entry.accessLevel}
                          </Badge>
                        ))}
                          {mailbox.access.length > 4 ? <span className="tiny muted">+{mailbox.access.length - 4} more</span> : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="stack gap-4" style={{ alignItems: "flex-end" }}>
                    <div className="inline wrap" style={{ gap: 6 }}>
                      <Badge tone={mailbox.enabled ? "success" : "neutral"}>{mailbox.enabled ? "Enabled" : "Disabled"}</Badge>
                      <Badge tone="outline">{mailbox.authType === "oauth" ? "OAuth" : "App password"}</Badge>
                      <Badge tone={mailbox.syncEnabled ? "outline" : "neutral"}>{mailbox.syncEnabled ? "Inbound on" : "Inbound off"}</Badge>
                    </div>
                    {canUseMailOperations && status ? (
                      <div className="tiny muted" style={{ textAlign: "right" }}>
                        <Badge tone={status.status === "healthy" ? "success" : status.status === "attention" ? "warning" : "neutral"}>
                          {status.status}
                        </Badge>
                        <div style={{ marginTop: 4 }}>
                          Outbox {status.outbox.queued} queued · {status.outbox.failed} failed
                          {status.slaBreaches ? ` · ${status.slaBreaches} SLA due` : ""}
                        </div>
                      </div>
                    ) : null}
                    {canUseMailOperations && mailbox.deliverabilityReport ? (
                      <div className="tiny muted" style={{ textAlign: "right" }}>
                        SPF {mailbox.deliverabilityReport.spf?.ok ? "ok" : "missing"} · DMARC{" "}
                        {mailbox.deliverabilityReport.dmarc?.ok ? "ok" : "missing"}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="inline wrap" style={{ gap: 6, marginTop: 14 }}>
                  {canUseMailOperations ? (
                    <>
                      <Button size="sm" variant="outline" icon={<Users size={14} />} onClick={() => void openAccess(mailbox)}>
                        Access
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void openHistory(mailbox)}>
                        History
                      </Button>
                    </>
                  ) : null}
                  <Button size="sm" variant="outline" onClick={() => openEdit(mailbox)}>
                    Edit
                  </Button>
                  {mailbox.authType === "oauth" ? (
                    <Button size="sm" variant="outline" icon={<ShieldCheck size={14} />} onClick={() => void connectOAuth(mailbox)}>
                      {mailbox.oauthConnected ? "Reconnect" : "Connect"} {mailbox.oauthProvider ?? "OAuth"}
                    </Button>
                  ) : null}
                  {mailbox.authType === "oauth" && mailbox.oauthConnected ? (
                    <Button size="sm" variant="ghost" onClick={() => void disconnectOAuth(mailbox)}>
                      Disconnect
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    loading={testingId === mailbox.id}
                    disabled={testingId !== null}
                    onClick={() => void test(mailbox)}
                  >
                    Test connection
                  </Button>
                  {canUseMailOperations ? (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={checkingId === mailbox.id}
                      disabled={checkingId !== null}
                      onClick={() => void checkDeliverability(mailbox)}
                    >
                      Deliverability
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RefreshCw size={14} />}
                    loading={syncingId === mailbox.id}
                    disabled={!mailbox.syncEnabled || syncingId !== null}
                    onClick={() => void sync(mailbox)}
                  >
                    Sync now
                  </Button>
                  {canUseMailOperations ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={exportingId === mailbox.id}
                      disabled={exportingId !== null}
                      onClick={() => void exportMailbox(mailbox)}
                    >
                      Export
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setDeleteTarget(mailbox)}>
                    Remove
                  </Button>
                </div>
                {canUseMailOperations && mailbox.deliverabilityReport ? (
                  <div className="stack gap-4" style={{ marginTop: 10 }}>
                    <div className="tiny muted">SPF: {mailbox.deliverabilityReport.spf?.detail}</div>
                    <div className="tiny muted">DMARC: {mailbox.deliverabilityReport.dmarc?.detail}</div>
                    <div className="tiny muted">DKIM: {mailbox.deliverabilityReport.dkim?.detail}</div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {mailboxData.data && !mailboxData.data.mailboxes.length ? (
        <div className="settings-card">
          <div className="small muted">No mailbox configured. Add one to send and receive email.</div>
        </div>
      ) : null}

      {canUseMailOperations ? (
        <div className="settings-card">
          <div className="row-between">
            <div>
              <h3 className="section-title" style={{ fontSize: 16 }}>Suppression list</h3>
            <p className="small muted">
              Addresses that bounced permanently, complained, or unsubscribed. Sequence mail to these addresses is blocked.
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={suppressions.reload}>
            Refresh
          </Button>
        </div>
        <div className="stack gap-8" style={{ marginTop: 10 }}>
          {suppressions.data?.suppressions.length ? (
            suppressions.data.suppressions.slice(0, 50).map((row) => (
              <div key={row.id} className="row-between" style={{ gap: 12, borderBottom: "1px solid var(--border)", padding: "6px 0" }}>
                <div style={{ minWidth: 0 }}>
                  <div className="small truncate">{row.email}</div>
                  <div className="tiny muted">
                    {row.reason} · {row.scope === "marketing" ? "Marketing only" : "All mail"} ·{" "}
                    {formatDateTime(row.createdAt)} {row.detail ? `· ${row.detail}` : ""}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void removeSuppression(row)}>
                  Remove
                </Button>
              </div>
            ))
          ) : (
            <div className="small muted">No suppressed addresses.</div>
          )}
          </div>
        </div>
      ) : null}

      {canUseMailOperations ? (
        <div className="settings-card">
          <div className="row-between">
            <div>
              <h3 className="section-title" style={{ fontSize: 16 }}>Quarantined messages</h3>
            <p className="small muted">
              Inbound mail held by the spam score or a blocked sender. Quarantined messages never appear in the inbox or
              search until released.
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={spamQuarantine.reload}>
            Refresh
          </Button>
        </div>
        <div className="stack gap-8" style={{ marginTop: 10 }}>
          {spamQuarantine.data?.messages.length ? (
            spamQuarantine.data.messages.slice(0, 50).map((row) => (
              <div
                key={row.id}
                className="row-between"
                style={{ gap: 12, borderBottom: "1px solid var(--border)", padding: "8px 0" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="small truncate">{row.subject ?? "(No subject)"}</div>
                  <div className="tiny muted truncate">
                    {row.fromEmail ?? "Unknown sender"} · {row.conversation.mailbox?.email ?? "Unassigned"} · score{" "}
                    {row.spamScore} · {formatDateTime(row.createdAt)}
                  </div>
                  <div className="tiny muted truncate">{row.spamDetail ?? row.body.slice(0, 160)}</div>
                </div>
                <div className="inline" style={{ gap: 4 }}>
                  <Button size="sm" variant="outline" onClick={() => void reviewSpam(row, "release")}>
                    Release
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={row.legalHold || row.conversation.legalHold}
                    title={row.legalHold || row.conversation.legalHold ? "Remove the legal hold first" : undefined}
                    onClick={() => void reviewSpam(row, "delete")}
                  >
                    Delete
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <div className="small muted">No quarantined messages.</div>
          )}
          </div>
        </div>
      ) : null}

      {canUseMailOperations ? (
        <div className="settings-card">
          <div className="row-between">
            <div>
              <h3 className="section-title" style={{ fontSize: 16 }}>Quarantined attachments</h3>
            <p className="small muted">
              Files held by the attachment policy or the configured scanner. Release only after a clean rescan, or
              reject to delete the blob. Quarantined files are never downloadable.
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={quarantine.reload}>
            Refresh
          </Button>
        </div>
        <div className="stack gap-8" style={{ marginTop: 10 }}>
          {quarantine.data?.attachments.length ? (
            quarantine.data.attachments.slice(0, 50).map((row) => (
              <div
                key={`${row.kind}-${row.id}`}
                className="row-between"
                style={{ gap: 12, borderBottom: "1px solid var(--border)", padding: "6px 0" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="small truncate">{row.filename}</div>
                  <div className="tiny muted">
                    {row.mailboxEmail ?? "Unassigned"} · {Math.max(1, Math.round(row.size / 1024))} KB ·{" "}
                    {formatDateTime(row.createdAt)}
                    {row.scanDetail ? ` · ${row.scanDetail}` : ""}
                  </div>
                </div>
                <div className="inline" style={{ gap: 4 }}>
                  <Button size="sm" variant="outline" onClick={() => void reviewQuarantined(row, "release")}>
                    Release
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void reviewQuarantined(row, "reject")}>
                    Reject
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <div className="small muted">No quarantined attachments.</div>
          )}
          </div>
        </div>
      ) : null}

      <Modal
        open={open}
        title={editing ? "Edit mailbox" : "Add mailbox"}
        subtitle="Credentials are encrypted at rest. Use an app password or connect with OAuth."
        onClose={() => setOpen(false)}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" icon={<Send size={14} />} loading={saving} onClick={() => void save()}>
              Save mailbox
            </Button>
          </>
        }
      >
        <div className="stack gap-12">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <Field label="Mailbox name" required>
              <TextInput value={form.name} onChange={(event) => update("name", event.target.value)} placeholder="Sales inbox" />
            </Field>
            <Field label="From email" required>
              <TextInput
                type="email"
                value={form.email}
                onChange={(event) => update("email", event.target.value)}
                placeholder="sales@example.com"
              />
            </Field>
            <Field label="From name" required>
              <TextInput value={form.fromName} onChange={(event) => update("fromName", event.target.value)} placeholder="Moonlight Sales" />
            </Field>
            <Field label="Reply-to address" hint="Optional">
              <TextInput
                type="email"
                value={form.replyTo}
                onChange={(event) => update("replyTo", event.target.value)}
                placeholder="replies@example.com"
              />
            </Field>
            <Field label="Sign-in method">
              <Select
                value={form.authType}
                onChange={(event) => update("authType", event.target.value as "password" | "oauth")}
              >
                <option value="password">App password</option>
                <option value="oauth">OAuth (Google / Microsoft)</option>
              </Select>
            </Field>
            <Field label="OAuth provider" hint={form.authType === "oauth" ? "Save, then connect from the mailbox card." : "Only used with OAuth."}>
              <Select
                value={form.oauthProvider}
                onChange={(event) => update("oauthProvider", event.target.value)}
                disabled={form.authType !== "oauth"}
              >
                <option value="google">Google Workspace / Gmail</option>
                <option value="microsoft">Microsoft 365 / Outlook</option>
              </Select>
            </Field>
            <Field label="Login username" required>
              <TextInput value={form.username} onChange={(event) => update("username", event.target.value)} autoComplete="username" />
            </Field>
            <Field
              label="Password / app password"
              required={!editing && form.authType === "password"}
              hint={form.authType === "oauth" ? "Not used when OAuth is connected." : editing ? "Leave blank to keep the current password." : "Stored encrypted; never returned by the API."}
            >
              <TextInput
                type="password"
                value={form.password}
                onChange={(event) => update("password", event.target.value)}
                autoComplete="new-password"
                disabled={form.authType === "oauth"}
              />
            </Field>
            <Field label="Signatures" hint="Appended to outbound mail. Team members can set their own in account settings.">
              <TextInput value={form.signature} onChange={(event) => update("signature", event.target.value)} placeholder="The Brightwave team" />
            </Field>
            <Field label="Send-as aliases" hint="Comma separated; verified addresses only.">
              <TextInput value={form.aliases} onChange={(event) => update("aliases", event.target.value)} placeholder="billing@example.com" />
            </Field>
          </div>

          <div className="section-title" style={{ fontSize: 15 }}>SMTP sending</div>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 100px 1fr", gap: 12 }}>
            <Field label="SMTP host" required>
              <TextInput value={form.smtpHost} onChange={(event) => update("smtpHost", event.target.value)} placeholder="smtp.example.com" />
            </Field>
            <Field label="Port" required>
              <TextInput type="number" value={String(form.smtpPort)} onChange={(event) => update("smtpPort", Number(event.target.value))} />
            </Field>
            <Field label="Security" required>
              <Select value={form.smtpSecure ? "tls" : "starttls"} onChange={(event) => update("smtpSecure", event.target.value === "tls")}>
                <option value="starttls">STARTTLS</option>
                <option value="tls">TLS (465)</option>
              </Select>
            </Field>
          </div>

          <div className="section-title" style={{ fontSize: 15 }}>IMAP receiving</div>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 100px 1fr 1fr", gap: 12 }}>
            <Field label="IMAP host" required>
              <TextInput value={form.imapHost} onChange={(event) => update("imapHost", event.target.value)} placeholder="imap.example.com" />
            </Field>
            <Field label="Port" required>
              <TextInput type="number" value={String(form.imapPort)} onChange={(event) => update("imapPort", Number(event.target.value))} />
            </Field>
            <Field label="Security" required>
              <Select value={form.imapSecure ? "tls" : "starttls"} onChange={(event) => update("imapSecure", event.target.value === "tls")}>
                <option value="tls">TLS (993)</option>
                <option value="starttls">STARTTLS (143)</option>
              </Select>
            </Field>
            <Field label="Inbox folder" required>
              <TextInput value={form.folder} onChange={(event) => update("folder", event.target.value)} placeholder="INBOX" />
            </Field>
            <Field label="Sent folder">
              <TextInput value={form.sentFolder} onChange={(event) => update("sentFolder", event.target.value)} placeholder="Sent" />
            </Field>
            <Field label="Drafts folder">
              <TextInput value={form.draftsFolder} onChange={(event) => update("draftsFolder", event.target.value)} placeholder="Drafts" />
            </Field>
          </div>

          <div className="inline wrap" style={{ gap: 16, marginTop: 4 }}>
            <CheckOption checked={form.enabled} onChange={(value) => update("enabled", value)} label="Enabled" />
            <CheckOption checked={form.syncEnabled} onChange={(value) => update("syncEnabled", value)} label="Sync inbound mail" />
            <CheckOption checked={form.syncSent} onChange={(value) => update("syncSent", value)} label="Sync sent mail" />
            <CheckOption checked={form.syncDrafts} onChange={(value) => update("syncDrafts", value)} label="Sync drafts" />
            <CheckOption checked={form.syncReadState} onChange={(value) => update("syncReadState", value)} label="Sync read state" />
            <CheckOption checked={form.isDefault} onChange={(value) => update("isDefault", value)} label="Default mailbox" />
            <CheckOption
              checked={form.ignoreAutoReplies}
              onChange={(value) => update("ignoreAutoReplies", value)}
              label="Ignore auto-replies"
            />
          </div>

          <Field
            label="Initial backfill (days)"
            hint="On the first sync, import mail from this many days back (max 3,650). Leave blank for the newest 50 messages."
          >
            <TextInput
              type="number"
              min={1}
              max={3650}
              value={form.backfillDays}
              onChange={(event) => update("backfillDays", event.target.value)}
              placeholder="30"
              style={{ maxWidth: 220 }}
            />
          </Field>

          {canUseMailOperations ? (
            <>
          <div className="section-title" style={{ fontSize: 15 }}>Spam and blocked senders</div>
          <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 12, alignItems: "start" }}>
            <Field label="Quarantine score" hint="1–10. Lower holds more mail.">
              <TextInput
                type="number"
                min={1}
                max={10}
                value={form.spamThreshold}
                onChange={(event) => update("spamThreshold", event.target.value)}
              />
            </Field>
            <Field label="Blocked senders" hint="One email address or domain per line. Domains block every sender at that domain.">
              <textarea
                className="textarea"
                rows={3}
                value={form.spamBlocklist}
                onChange={(event) => update("spamBlocklist", event.target.value)}
                placeholder={"spam.example.com\nbad-sender@example.net"}
              />
            </Field>
          </div>

          <div className="section-title" style={{ fontSize: 15 }}>Routing and response targets</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12 }}>
            <Field label="Routing">
              <Select
                value={form.routingStrategy}
                onChange={(event) => update("routingStrategy", event.target.value as MailboxForm["routingStrategy"])}
              >
                <option value="none">Leave unassigned</option>
                <option value="round_robin">Round-robin</option>
                <option value="team">Team queue</option>
              </Select>
            </Field>
            <Field label="Routing team" hint={form.routingStrategy === "team" ? "Required for team routing." : "Optional"}>
              <Select
                value={form.routingTeamId}
                onChange={(event) => update("routingTeamId", event.target.value)}
                disabled={form.routingStrategy === "none"}
              >
                <option value="">No team</option>
                {(mailboxData.data?.teams ?? []).map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="First response (minutes)">
              <TextInput
                type="number"
                min={1}
                value={form.slaFirstResponseMinutes}
                onChange={(event) => update("slaFirstResponseMinutes", event.target.value)}
                placeholder="60"
              />
            </Field>
            <Field label="Next response (minutes)">
              <TextInput
                type="number"
                min={1}
                value={form.slaNextResponseMinutes}
                onChange={(event) => update("slaNextResponseMinutes", event.target.value)}
                placeholder="240"
              />
            </Field>
            <Field label="Sends per hour" hint="Blank means no limit.">
              <TextInput
                type="number"
                min={1}
                value={form.maxPerHour}
                onChange={(event) => update("maxPerHour", event.target.value)}
                placeholder="100"
              />
            </Field>
            <Field label="Sends per day" hint="Blank means no limit.">
              <TextInput
                type="number"
                min={1}
                value={form.maxPerDay}
                onChange={(event) => update("maxPerDay", event.target.value)}
                placeholder="1000"
              />
            </Field>
          </div>
          <div className="inline wrap" style={{ gap: 12, marginTop: 4 }}>
            <CheckOption
              checked={form.businessHoursEnabled}
              onChange={(value) => update("businessHoursEnabled", value)}
              label="Count SLA time in business hours"
            />
            <Field label="Timezone">
              <TextInput
                value={form.timezone}
                onChange={(event) => update("timezone", event.target.value)}
                placeholder="Europe/London"
                style={{ width: 180 }}
              />
            </Field>
            {form.businessHoursEnabled ? (
              <>
                <Field label="Days" hint="0 = Sunday, 6 = Saturday">
                  <TextInput
                    value={form.businessDays}
                    onChange={(event) => update("businessDays", event.target.value)}
                    placeholder="1,2,3,4,5"
                    style={{ width: 130 }}
                  />
                </Field>
                <Field label="Start">
                  <TextInput
                    type="time"
                    value={form.businessStart}
                    onChange={(event) => update("businessStart", event.target.value)}
                  />
                </Field>
                <Field label="End">
                  <TextInput
                    type="time"
                    value={form.businessEnd}
                    onChange={(event) => update("businessEnd", event.target.value)}
                  />
                </Field>
              </>
            ) : null}
          </div>
            </>
          ) : null}
          <p className="tiny muted">
            The first sync imports the most recent 50 messages from the inbox, sent and drafts folders. Existing mail is
            never deleted or marked read. SMTP and IMAP hosts must be public; set MAILBOX_ALLOW_PRIVATE_HOSTS=true only
            for a deliberate self-hosted mail server.
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(accessTarget)}
        title="Mailbox access"
        subtitle="Assign this shared mailbox to users or whole teams. Super Admin always has full access."
        onClose={() => setAccessTarget(null)}
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setAccessTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={accessSaving} onClick={() => void saveAccess()}>
              Save access
            </Button>
          </>
        }
      >
        <div className="stack gap-12">
          <div className="small muted">{accessTarget ? `${accessTarget.name} · ${accessTarget.email}` : ""}</div>
          {accessLoading ? <LoadingState label="Loading access" /> : null}
          {!accessLoading && !accessUsers.length ? <div className="small muted">No active users are available to assign.</div> : null}
          {accessUsers.map((user) => (
            <div key={user.id} className="row-between" style={{ gap: 12, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
              <div style={{ minWidth: 0 }}>
                <div className="strong truncate">{user.name}</div>
                <div className="tiny muted truncate">
                  {user.email} · {user.role === "admin" ? "Admin" : "Member"}
                  {user.team ? ` · ${user.team.name}` : ""}
                </div>
              </div>
              <div className="inline" style={{ gap: 6 }}>
                <TextInput
                  type="date"
                  value={accessExpiry[user.id] ?? ""}
                  onChange={(event) => setAccessExpiry((current) => ({ ...current, [user.id]: event.target.value }))}
                  style={{ width: 140 }}
                  aria-label={`Access expiry for ${user.name}`}
                  title="Optional: access ends on this date"
                />
                <Select
                  value={accessDraft[user.id] ?? "none"}
                  onChange={(event) =>
                    setAccessDraft((current) => ({
                      ...current,
                      [user.id]: event.target.value as MailboxAccessLevel | "none",
                    }))
                  }
                  style={{ width: 160 }}
                  aria-label={`Access for ${user.name}`}
                >
                  <option value="none">No access</option>
                  <option value="view">View only</option>
                  <option value="reply">Reply &amp; send</option>
                  <option value="manage">Manage inbox</option>
                </Select>
              </div>
            </div>
          ))}
          {accessTeams.length ? (
            <>
              <div className="section-title" style={{ fontSize: 15, marginTop: 8 }}>Teams</div>
              {accessTeams.map((team) => (
                <div key={team.id} className="row-between" style={{ gap: 12, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                  <div className="small">Team · {team.name}</div>
                  <div className="inline" style={{ gap: 6 }}>
                  <TextInput
                    type="date"
                    value={teamExpiry[team.id] ?? ""}
                    onChange={(event) => setTeamExpiry((current) => ({ ...current, [team.id]: event.target.value }))}
                    style={{ width: 140 }}
                    aria-label={`Access expiry for ${team.name}`}
                    title="Optional: access ends on this date"
                  />
                  <Select
                    value={teamDraft[team.id] ?? "none"}
                    onChange={(event) =>
                      setTeamDraft((current) => ({
                        ...current,
                        [team.id]: event.target.value as MailboxAccessLevel | "none",
                      }))
                    }
                    style={{ width: 160 }}
                    aria-label={`Access for ${team.name}`}
                  >
                    <option value="none">No access</option>
                    <option value="view">View only</option>
                    <option value="reply">Reply &amp; send</option>
                    <option value="manage">Manage inbox</option>
                  </Select>
                  </div>
                </div>
              ))}
            </>
          ) : null}
          <p className="tiny muted">
            View only can read and download attachments. Reply &amp; send can answer and send from this mailbox. Manage
            inbox can also assign conversations and retry failed outbox deliveries. Expired grants stop working
            automatically.
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(historyTarget)}
        title="Access history"
        subtitle={historyTarget ? `${historyTarget.name} · ${historyTarget.email}` : undefined}
        onClose={() => setHistoryTarget(null)}
        footer={
          <Button variant="outline" onClick={() => setHistoryTarget(null)}>
            Close
          </Button>
        }
      >
        {historyLoading ? <LoadingState label="Loading access history" /> : null}
        {!historyLoading && !historyRows.length ? (
          <p className="small muted">No access changes have been recorded for this mailbox yet.</p>
        ) : null}
        <div className="stack gap-8">
          {historyRows.map((row) => (
            <div key={row.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
              <div className="small">{row.summary}</div>
              <div className="tiny muted">
                {row.action} · {formatDateTime(row.createdAt)}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove mailbox?"
        message={`Remove ${deleteTarget?.email ?? "this mailbox"}? Existing conversations and sent messages remain.`}
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
