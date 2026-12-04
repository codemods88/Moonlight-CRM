import { useState } from "react";
import { ArchiveRestore, Plus, Send, Trash2 } from "lucide-react";
import { Badge, Button, ErrorState, LoadingState, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { useAuth } from "../../lib/auth";
import { formatDateTime } from "../../lib/format";

type CustomField = {
  id: string;
  objectType: string;
  key: string;
  label: string;
  type: string;
  options: string[];
  required: boolean;
};

export function CustomFieldsSection({ isAdmin }: { isAdmin: boolean }) {
  const fields = useApi<{ fields: CustomField[] }>("/custom-fields?objectType=contact");
  const toast = useToast();
  const [label, setLabel] = useState("");
  const [type, setType] = useState("text");
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      await api.post("/custom-fields", { objectType: "contact", label: label.trim(), type });
      setLabel("");
      fields.reload();
      toast.success("Custom field added.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the field.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (field: CustomField) => {
    try {
      await api.del(`/custom-fields/${field.id}`);
      fields.reload();
      toast.success("Custom field removed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the field.");
    }
  };

  return (
    <div className="settings-card">
      <h2 className="section-title">Contact custom fields</h2>
      <p className="small muted" style={{ marginBottom: 14 }}>
        Add workspace-specific fields to contact records. Values are stored per record and scoped to this workspace.
      </p>
      {isAdmin ? (
        <div className="inline" style={{ gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
          <TextInput
            value={label}
            placeholder="Field label, e.g. Roof type"
            aria-label="Custom field label"
            style={{ minWidth: 240, flex: 1 }}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Select aria-label="Custom field type" value={type} onChange={(event) => setType(event.target.value)}>
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="date">Date</option>
            <option value="boolean">Yes/No</option>
            <option value="select">Select</option>
          </Select>
          <Button variant="primary" icon={<Plus size={14} />} loading={busy} onClick={() => void create()}>
            Add field
          </Button>
        </div>
      ) : null}
      {fields.loading ? <LoadingState label="Loading custom fields" /> : null}
      {fields.error ? <ErrorState message={fields.error} onRetry={fields.reload} /> : null}
      {fields.data?.fields.map((field) => (
        <div className="recent-activity" key={field.id}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="strong">{field.label}</div>
            <div className="tiny muted">
              {field.key} · {field.type}
            </div>
          </div>
          <Badge tone="outline">Contact</Badge>
          {isAdmin ? (
            <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void remove(field)}>
              Remove
            </Button>
          ) : null}
        </div>
      ))}
      {fields.data && !fields.data.fields.length ? <div className="small muted">No custom fields yet.</div> : null}
    </div>
  );
}

type OutboxEmail = {
  id: string;
  toEmail: string;
  subject: string;
  body: string;
  status: string;
  kind: string;
  error?: string | null;
  mailbox?: { id: string; name: string; email: string } | null;
  createdAt: string;
};

export function OutboxSection({ isAdmin }: { isAdmin: boolean }) {
  const outbox = useApi<{
    emails: OutboxEmail[];
    counts: { queued: number; sending: number; sent: number; failed: number; discarded: number };
  }>("/outbox");
  const toast = useToast();
  const { user } = useAuth();
  const available = useApi<{ mailboxes: { id: string; accessLevel?: "view" | "reply" | "manage" }[] }>(
    "/mailboxes/available",
  );
  const levelFor = (email: OutboxEmail): "view" | "reply" | "manage" => {
    if (!email.mailbox) return isAdmin ? "manage" : "view";
    if (user?.role === "super_admin") return "manage";
    return available.data?.mailboxes.find((mailbox) => mailbox.id === email.mailbox?.id)?.accessLevel ?? "view";
  };

  const setStatus = async (email: OutboxEmail, status: string) => {
    try {
      await api.patch(`/outbox/${email.id}`, { status });
      outbox.reload();
      toast.success(`Email marked ${status}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the email.");
    }
  };

  const sendNow = async (email: OutboxEmail) => {
    try {
      await api.post(`/outbox/${email.id}/send`, {});
      outbox.reload();
      toast.success("Email sent through the mailbox.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send the email.");
      outbox.reload();
    }
  };

  return (
    <div className="settings-card">
      <div className="row-between">
        <div>
          <h2 className="section-title">Email outbox</h2>
          <p className="small muted">Every attempted email is recorded here. Automatic mode sends through the workspace mailbox; approval mode waits for someone with reply access.</p>
        </div>
        <div className="inline" style={{ gap: 6 }}>
          <Badge tone="warning">{outbox.data?.counts.queued ?? 0} queued</Badge>
          <Badge tone="danger">{outbox.data?.counts.failed ?? 0} failed</Badge>
          <Badge tone="success">{outbox.data?.counts.sent ?? 0} sent</Badge>
        </div>
      </div>
      {outbox.loading ? <LoadingState label="Loading outbox" /> : null}
      {outbox.error ? <ErrorState message={outbox.error} onRetry={outbox.reload} /> : null}
      <div style={{ marginTop: 14 }}>
        {outbox.data?.emails.map((email) => (
          <div className="recent-activity" key={email.id} style={{ alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="strong truncate">{email.subject}</div>
              <div className="tiny muted">
                To {email.toEmail} · {email.kind} · {formatDateTime(email.createdAt)}
                {email.mailbox ? ` · via ${email.mailbox.email}` : ""}
              </div>
              {email.error ? <div className="tiny field-error">{email.error}</div> : null}
              <div className="small muted" style={{ marginTop: 4, whiteSpace: "pre-wrap", maxHeight: 60, overflow: "hidden" }}>
                {email.body}
              </div>
            </div>
            <Badge tone={email.status === "queued" ? "warning" : email.status === "sent" ? "success" : "neutral"}>
              {email.status}
            </Badge>
            {(email.status === "queued" || email.status === "failed") ? (
              (() => {
                const level = levelFor(email);
                const canSend = email.status === "failed" ? level === "manage" : level !== "view";
                const canManage = level === "manage";
                if (!canSend && !canManage) return null;
                return (
                  <div className="inline" style={{ gap: 4 }}>
                    {email.mailbox && canSend ? (
                      <Button size="sm" variant="ghost" icon={<Send size={14} />} onClick={() => void sendNow(email)}>
                        {email.status === "failed" ? "Retry" : "Send now"}
                      </Button>
                    ) : null}
                    {!email.mailbox && canManage ? (
                      <Button size="sm" variant="ghost" icon={<Send size={14} />} onClick={() => void setStatus(email, "sent")}>
                        Mark sent
                      </Button>
                    ) : null}
                    {canManage ? (
                      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void setStatus(email, "discarded")}>
                        Discard
                      </Button>
                    ) : null}
                  </div>
                );
              })()
            ) : null}
          </div>
        ))}
        {outbox.data && !outbox.data.emails.length ? <div className="small muted">The outbox is empty.</div> : null}
      </div>
    </div>
  );
}

type TrashRow = {
  id: string;
  objectType: string;
  name: string;
  deletedAt: string | null;
  email?: string;
  domain?: string;
};

export function TrashSection({ isAdmin }: { isAdmin: boolean }) {
  const [objectType, setObjectType] = useState("");
  const trash = useApi<{ rows: TrashRow[] }>(`/trash${objectType ? `?objectType=${objectType}` : ""}`);
  const toast = useToast();

  const restore = async (row: TrashRow) => {
    try {
      await api.post("/trash/restore", { objectType: row.objectType, ids: [row.id] });
      trash.reload();
      toast.success("Record restored.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not restore the record.");
    }
  };

  const purge = async (row: TrashRow) => {
    try {
      await api.del("/trash", { objectType: row.objectType, ids: [row.id] });
      trash.reload();
      toast.success("Record permanently deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the record.");
    }
  };

  return (
    <div className="settings-card">
      <div className="row-between">
        <div>
          <h2 className="section-title">Trash</h2>
          <p className="small muted">Deleted records stay here until restored or permanently removed.</p>
        </div>
        <Select aria-label="Trash record type" value={objectType} onChange={(event) => setObjectType(event.target.value)}>
          <option value="">All record types</option>
          <option value="contact">Contacts</option>
          <option value="company">Companies</option>
          <option value="deal">Deals</option>
          <option value="ticket">Tickets</option>
        </Select>
      </div>
      {trash.loading ? <LoadingState label="Loading trash" /> : null}
      {trash.error ? <ErrorState message={trash.error} onRetry={trash.reload} /> : null}
      <div style={{ marginTop: 14 }}>
        {trash.data?.rows.map((row) => (
          <div className="recent-activity" key={`${row.objectType}-${row.id}`}>
            <Badge tone="outline">{row.objectType}</Badge>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="strong truncate">{row.name}</div>
              <div className="tiny muted">Deleted {row.deletedAt ? formatDateTime(row.deletedAt) : "--"}</div>
            </div>
            <Button size="sm" variant="ghost" icon={<ArchiveRestore size={14} />} onClick={() => void restore(row)}>
              Restore
            </Button>
            {isAdmin ? (
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => void purge(row)}>
                Delete forever
              </Button>
            ) : null}
          </div>
        ))}
        {trash.data && !trash.data.rows.length ? <div className="small muted">Nothing in the trash.</div> : null}
      </div>
    </div>
  );
}
