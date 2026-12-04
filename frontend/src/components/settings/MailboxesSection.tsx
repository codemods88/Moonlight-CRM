import { useState } from "react";
import { Mail, Plus, RefreshCw, Send, Trash2, Users } from "lucide-react";
import { Badge, Button, ConfirmDialog, ErrorState, Field, LoadingState, Modal, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDateTime } from "../../lib/format";

type Mailbox = {
  id: string;
  name: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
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
  access: {
    userId: string;
    accessLevel: MailboxAccessLevel;
    user: { id: string; name: string; email: string; role: string };
  }[];
  createdAt: string;
  updatedAt: string;
};

type MailboxAccessLevel = "view" | "reply" | "manage";

type MailboxesResponse = { mailboxes: Mailbox[]; sendMode: "approval" | "automatic" };

type AccessUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  team: { id: string; name: string } | null;
  accessLevel: MailboxAccessLevel | null;
};

type MailboxAccessResponse = { mailbox: { id: string; name: string; email: string }; users: AccessUser[] };

type MailboxForm = {
  name: string;
  email: string;
  fromName: string;
  replyTo: string;
  username: string;
  password: string;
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

export function MailboxesSection() {
  const mailboxData = useApi<MailboxesResponse>("/mailboxes");
  const toast = useToast();
  const [editing, setEditing] = useState<Mailbox | null>(null);
  const [form, setForm] = useState<MailboxForm>(EMPTY_FORM);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Mailbox | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [accessTarget, setAccessTarget] = useState<Mailbox | null>(null);
  const [accessUsers, setAccessUsers] = useState<AccessUser[]>([]);
  const [accessDraft, setAccessDraft] = useState<Record<string, MailboxAccessLevel | "none">>({});
  const [accessLoading, setAccessLoading] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);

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
    if (!editing && !form.password) {
      toast.error("Enter the mailbox password.");
      return;
    }
    setSaving(true);
    try {
      const payload = { ...form, replyTo: form.replyTo || null, password: form.password || undefined };
      if (editing) await api.patch(`/mailboxes/${editing.id}`, payload);
      else await api.post("/mailboxes", payload);
      toast.success(editing ? "Mailbox updated. Test it after saving." : "Mailbox added. Test the connection next.");
      setOpen(false);
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the mailbox.");
    } finally {
      setSaving(false);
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
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not sync the mailbox.");
    } finally {
      setSyncingId(null);
    }
  };

  const openAccess = async (mailbox: Mailbox) => {
    setAccessTarget(mailbox);
    setAccessLoading(true);
    setAccessUsers([]);
    setAccessDraft({});
    try {
      const result = await api.get<MailboxAccessResponse>(`/mailboxes/${mailbox.id}/access`);
      setAccessUsers(result.users);
      setAccessDraft(
        Object.fromEntries(result.users.map((user) => [user.id, user.accessLevel ?? "none"])) as Record<
          string,
          MailboxAccessLevel | "none"
        >,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load mailbox access.");
      setAccessTarget(null);
    } finally {
      setAccessLoading(false);
    }
  };

  const saveAccess = async () => {
    if (!accessTarget) return;
    setAccessSaving(true);
    try {
      const access = Object.entries(accessDraft)
        .filter(([, level]) => level !== "none")
        .map(([userId, accessLevel]) => ({ userId, accessLevel }));
      await api.put(`/mailboxes/${accessTarget.id}/access`, { access });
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

  const setSendMode = async (sendMode: "approval" | "automatic") => {
    try {
      await api.patch("/mailboxes/settings", { sendMode });
      toast.success(sendMode === "automatic" ? "Outbound email will send automatically." : "Outbound email now needs approval.");
      mailboxData.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change the sending mode.");
    }
  };

  return (
    <div className="stack gap-16">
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
              onChange={(event) => void setSendMode(event.target.value as "approval" | "automatic")}
              style={{ marginTop: 6 }}
              aria-label="Mailbox sending mode"
            >
              <option value="approval">Queue until an admin sends</option>
              <option value="automatic">Send automatically</option>
            </Select>
          </div>
          <div>
            <div className="detail-item-label">How delivery works</div>
            <p className="small muted" style={{ marginTop: 6 }}>
              Automatic mode sends sequence and inbox email immediately. Approval mode keeps every message in the Email
              outbox until someone with reply access sends it.
            </p>
          </div>
        </div>
      </div>

      {mailboxData.loading ? <LoadingState label="Loading mailboxes" /> : null}
      {mailboxData.error ? <ErrorState message={mailboxData.error} onRetry={mailboxData.reload} /> : null}

      {mailboxData.data?.mailboxes.length ? (
        <div className="stack gap-12">
          {mailboxData.data.mailboxes.map((mailbox) => (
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
                      SMTP {mailbox.smtpHost}:{mailbox.smtpPort} · IMAP {mailbox.imapHost}:{mailbox.imapPort} · {mailbox.folder}
                    </div>
                    <div className="tiny muted" style={{ marginTop: 4 }}>
                      {mailbox.lastSyncAt ? `Last sync ${formatDateTime(mailbox.lastSyncAt)}` : "Not synced yet"}
                      {mailbox.lastSyncError ? ` · ${mailbox.lastSyncError}` : ""}
                    </div>
                    <div className="inline wrap" style={{ gap: 4, marginTop: 8 }}>
                      {mailbox.access.length ? (
                        mailbox.access.slice(0, 4).map((entry) => (
                          <Badge key={entry.userId} tone="outline" title={entry.user.email}>
                            {entry.user.name} · {entry.accessLevel}
                          </Badge>
                        ))
                      ) : (
                        <Badge tone="warning">Only Super Admin</Badge>
                      )}
                      {mailbox.access.length > 4 ? <span className="tiny muted">+{mailbox.access.length - 4} more</span> : null}
                    </div>
                  </div>
                </div>
                <div className="inline wrap" style={{ gap: 6 }}>
                  <Badge tone={mailbox.enabled ? "success" : "neutral"}>{mailbox.enabled ? "Enabled" : "Disabled"}</Badge>
                  <Badge tone="outline">{mailbox.syncEnabled ? "Inbound on" : "Inbound off"}</Badge>
                </div>
              </div>
              <div className="inline wrap" style={{ gap: 6, marginTop: 14 }}>
                <Button size="sm" variant="outline" icon={<Users size={14} />} onClick={() => void openAccess(mailbox)}>
                  Access
                </Button>
                <Button size="sm" variant="outline" onClick={() => openEdit(mailbox)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  loading={testingId === mailbox.id}
                  disabled={testingId !== null}
                  onClick={() => void test(mailbox)}
                >
                  Test connection
                </Button>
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
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setDeleteTarget(mailbox)}>
                  Remove
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {mailboxData.data && !mailboxData.data.mailboxes.length ? (
        <div className="settings-card">
          <div className="small muted">No mailbox configured. Add one to send and receive email.</div>
        </div>
      ) : null}

      <Modal
        open={open}
        title={editing ? "Edit mailbox" : "Add mailbox"}
        subtitle="Credentials are encrypted at rest. Use an app password, not your main account password."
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
            <Field label="Login username" required>
              <TextInput value={form.username} onChange={(event) => update("username", event.target.value)} autoComplete="username" />
            </Field>
            <Field
              label="Password / app password"
              required={!editing}
              hint={editing ? "Leave blank to keep the current password." : "Stored encrypted; never returned by the API."}
            >
              <TextInput
                type="password"
                value={form.password}
                onChange={(event) => update("password", event.target.value)}
                autoComplete="new-password"
              />
            </Field>
          </div>

          <div className="section-title" style={{ fontSize: 15 }}>SMTP sending</div>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 100px 1fr", gap: 12 }}>
            <Field label="SMTP host" required>
              <TextInput value={form.smtpHost} onChange={(event) => update("smtpHost", event.target.value)} placeholder="smtp.example.com" />
            </Field>
            <Field label="Port" required>
              <TextInput
                type="number"
                value={String(form.smtpPort)}
                onChange={(event) => update("smtpPort", Number(event.target.value))}
              />
            </Field>
            <Field label="Security" required>
              <Select
                value={form.smtpSecure ? "tls" : "starttls"}
                onChange={(event) => update("smtpSecure", event.target.value === "tls")}
              >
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
              <TextInput
                type="number"
                value={String(form.imapPort)}
                onChange={(event) => update("imapPort", Number(event.target.value))}
              />
            </Field>
            <Field label="Security" required>
              <Select
                value={form.imapSecure ? "tls" : "starttls"}
                onChange={(event) => update("imapSecure", event.target.value === "tls")}
              >
                <option value="tls">TLS (993)</option>
                <option value="starttls">STARTTLS (143)</option>
              </Select>
            </Field>
            <Field label="Folder" required>
              <TextInput value={form.folder} onChange={(event) => update("folder", event.target.value)} placeholder="INBOX" />
            </Field>
          </div>

          <div className="inline wrap" style={{ gap: 16, marginTop: 4 }}>
            <CheckOption checked={form.enabled} onChange={(value) => update("enabled", value)} label="Enabled" />
            <CheckOption checked={form.syncEnabled} onChange={(value) => update("syncEnabled", value)} label="Sync inbound mail" />
            <CheckOption checked={form.isDefault} onChange={(value) => update("isDefault", value)} label="Default mailbox" />
            <CheckOption
              checked={form.ignoreAutoReplies}
              onChange={(value) => update("ignoreAutoReplies", value)}
              label="Ignore auto-replies"
            />
          </div>
          <p className="tiny muted">
            The first sync imports the most recent 50 messages. Existing mail is never deleted or marked read. SMTP and
            IMAP hosts must be public; set MAILBOX_ALLOW_PRIVATE_HOSTS=true only for a deliberate self-hosted mail server.
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(accessTarget)}
        title="Mailbox access"
        subtitle="Assign this shared mailbox to active workspace users. Super Admin always has full access."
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
          <div className="small muted">
            {accessTarget ? `${accessTarget.name} · ${accessTarget.email}` : ""}
          </div>
          {accessLoading ? <LoadingState label="Loading access" /> : null}
          {!accessLoading && !accessUsers.length ? (
            <div className="small muted">No active users are available to assign.</div>
          ) : null}
          {accessUsers.map((user) => (
            <div key={user.id} className="row-between" style={{ gap: 12, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
              <div style={{ minWidth: 0 }}>
                <div className="strong truncate">{user.name}</div>
                <div className="tiny muted truncate">
                  {user.email} · {user.role === "admin" ? "Admin" : "Member"}
                  {user.team ? ` · ${user.team.name}` : ""}
                </div>
              </div>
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
          ))}
          <p className="tiny muted">
            View only can read and download attachments. Reply &amp; send can answer and send from this mailbox. Manage
            inbox can also assign conversations and retry failed outbox deliveries.
          </p>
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
