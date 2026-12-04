import { useEffect, useState } from "react";
import { Search, UserRound } from "lucide-react";
import { api } from "../lib/api";
import { useApi, useDebounced } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { useMeta } from "../lib/meta";
import { useToast } from "../lib/toast";
import { addBusinessDays, localDateInput, toIsoFromDateInput } from "../lib/format";
import type { Contact } from "../types";
import { Avatar, Button, Field, Select, TextArea, TextInput } from "./ui";

export function ContactPicker({
  selected,
  onSelect,
  label = "Contact",
  required,
}: {
  selected: Contact | null;
  onSelect: (contact: Contact | null) => void;
  label?: string;
  required?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(query, 200);
  const { data } = useApi<{ rows: Contact[] }>(
    debounced.trim() ? `/contacts?q=${encodeURIComponent(debounced.trim())}&pageSize=8` : null,
  );

  return (
    <div className="field" style={{ position: "relative" }}>
      <span className="field-label">
        {label}
        {required ? <span className="req">*</span> : null}
      </span>
      {selected ? (
        <div className="row-between" style={{ border: "1px solid var(--input-border)", borderRadius: 3, padding: "4px 8px", minHeight: 36 }}>
          <span className="inline" style={{ gap: 8, minWidth: 0 }}>
            <Avatar name={`${selected.firstName} ${selected.lastName}`} size={24} />
            <span className="truncate">
              {selected.firstName} {selected.lastName}
              <span className="tiny muted"> · {selected.email}</span>
            </span>
          </span>
          <button type="button" className="btn-link small" onClick={() => onSelect(null)}>
            Change
          </button>
        </div>
      ) : (
        <>
          <div style={{ position: "relative" }}>
            <Search size={15} className="search-strip-icon" style={{ top: 10 }} />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="Search by name, email or company"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
            />
          </div>
          {open && query.trim() ? (
            <div
              style={{
                position: "absolute",
                top: 58,
                left: 0,
                right: 0,
                background: "#fff",
                border: "1px solid var(--border)",
                boxShadow: "var(--shadow-md)",
                borderRadius: 3,
                zIndex: 20,
                maxHeight: 220,
                overflowY: "auto",
              }}
            >
              {(data?.rows ?? []).length === 0 ? (
                <div className="menu-label">No matching contacts.</div>
              ) : (
                (data?.rows ?? []).map((contact) => (
                  <button
                    type="button"
                    key={contact.id}
                    className="menu-item"
                    onClick={() => {
                      onSelect(contact);
                      setOpen(false);
                      setQuery("");
                    }}
                  >
                    <UserRound size={15} strokeWidth={1.75} />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block" }}>
                        {contact.firstName} {contact.lastName}
                      </span>
                      <span className="tiny muted">{contact.email}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

type FormProps = { onSaved: (record: unknown) => void; onCancel: () => void };

export function ContactForm({ onSaved, onCancel }: FormProps) {
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    title: "",
    city: "Sacramento",
    state: "CA",
    address: "",
    isHomeowner: false,
    lifecycleStage: "Lead",
    leadStatus: "New",
    ownerId: user?.id ?? "",
    companyId: "",
  });

  const update = (key: keyof typeof form, value: string | boolean) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const data = await api.post<{ record: Contact }>("/contacts", {
        ...form,
        companyId: form.companyId || null,
        ownerId: form.ownerId || user?.id,
      });
      toast.success("Contact created.");
      onSaved(data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the contact.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="form-grid">
        <Field label="First name" required>
          <TextInput value={form.firstName} onChange={(event) => update("firstName", event.target.value)} required autoFocus />
        </Field>
        <Field label="Last name" required>
          <TextInput value={form.lastName} onChange={(event) => update("lastName", event.target.value)} required />
        </Field>
      </div>
      <Field label="Email address" required>
        <TextInput type="email" value={form.email} onChange={(event) => update("email", event.target.value)} required />
      </Field>
      <div className="form-grid">
        <Field label="Phone number">
          <TextInput value={form.phone} onChange={(event) => update("phone", event.target.value)} placeholder="(916) 555-0123" />
        </Field>
        <Field label="Job title">
          <TextInput value={form.title} onChange={(event) => update("title", event.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="City">
          <TextInput value={form.city} onChange={(event) => update("city", event.target.value)} />
        </Field>
        <Field label="State">
          <TextInput value={form.state} onChange={(event) => update("state", event.target.value)} />
        </Field>
      </div>
      <Field label="Street address">
        <TextInput value={form.address} onChange={(event) => update("address", event.target.value)} />
      </Field>
      <Field label="Primary company">
        <Select value={form.companyId} onChange={(event) => update("companyId", event.target.value)}>
          <option value="">No company</option>
          {meta.companies.map((company) => (
            <option key={company.id} value={company.id}>
              {company.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="form-grid">
        <Field label="Contact owner">
          <Select value={form.ownerId} onChange={(event) => update("ownerId", event.target.value)}>
            {meta.users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Lifecycle stage">
          <Select value={form.lifecycleStage} onChange={(event) => update("lifecycleStage", event.target.value)}>
            {meta.lifecycleStages.map((stage) => (
              <option key={stage} value={stage}>
                {stage}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Lead status">
          <Select value={form.leadStatus} onChange={(event) => update("leadStatus", event.target.value)}>
            {meta.leadStatuses.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </Select>
        </Field>
        <label className="inline" style={{ gap: 8, paddingTop: 20, cursor: "pointer" }}>
          <input
            type="checkbox"
            className="checkbox"
            checked={form.isHomeowner}
            onChange={(event) => update("isHomeowner", event.target.checked)}
          />
          Homeowner
        </label>
      </div>
      {error ? <div className="danger-box">{error}</div> : null}
      <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Create contact
        </Button>
      </div>
    </form>
  );
}

export function CompanyForm({ onSaved, onCancel }: FormProps) {
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    domain: "",
    phone: "",
    industry: "Retail",
    city: "Sacramento",
    state: "CA",
    employeeCount: "",
    description: "",
    ownerId: user?.id ?? "",
  });
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const data = await api.post<{ record: unknown }>("/companies", {
        ...form,
        employeeCount: form.employeeCount === "" ? null : Number(form.employeeCount),
        ownerId: form.ownerId || user?.id,
      });
      toast.success("Company created.");
      onSaved(data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the company.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Company name" required>
        <TextInput value={form.name} onChange={(event) => update("name", event.target.value)} required autoFocus />
      </Field>
      <div className="form-grid">
        <Field label="Website / domain" hint="Use a .example domain for test records.">
          <TextInput value={form.domain} onChange={(event) => update("domain", event.target.value)} placeholder="company.example" />
        </Field>
        <Field label="Phone number">
          <TextInput value={form.phone} onChange={(event) => update("phone", event.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Industry">
          <TextInput value={form.industry} onChange={(event) => update("industry", event.target.value)} />
        </Field>
        <Field label="Employees">
          <TextInput type="number" min={0} value={form.employeeCount} onChange={(event) => update("employeeCount", event.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="City">
          <TextInput value={form.city} onChange={(event) => update("city", event.target.value)} />
        </Field>
        <Field label="Company owner">
          <Select value={form.ownerId} onChange={(event) => update("ownerId", event.target.value)}>
            {meta.users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Description">
        <TextArea value={form.description} onChange={(event) => update("description", event.target.value)} />
      </Field>
      {error ? <div className="danger-box">{error}</div> : null}
      <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Create company
        </Button>
      </div>
    </form>
  );
}

export function DealForm({ onSaved, onCancel }: FormProps) {
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const pipeline = meta.pipelines.find((item) => item.objectType === "deal") ?? meta.pipelines[0];
  const [contact, setContact] = useState<Contact | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    amount: "",
    stageId: pipeline?.stages[0]?.id ?? "",
    closeDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
    priority: "Medium",
    ownerId: user?.id ?? "",
    companyId: "",
    description: "",
    lostReason: "",
  });
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const stage = pipeline?.stages.find((item) => item.id === form.stageId);

  useEffect(() => {
    if (contact && !form.name) {
      update("name", `${contact.lastName} residence — solar proposal`);
      if (contact.companyId) update("companyId", contact.companyId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contact]);

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      if (!contact) throw new Error("Choose a primary contact for the deal.");
      const data = await api.post<{ record: unknown }>("/deals", {
        ...form,
        amount: Number(form.amount),
        closeDate: toIsoFromDateInput(form.closeDate),
        primaryContactId: contact.id,
        pipelineId: pipeline?.id,
        companyId: form.companyId || null,
        lostReason: stage?.isClosedLost ? form.lostReason : null,
      });
      toast.success("Deal created.");
      onSaved(data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the deal.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ContactPicker selected={contact} onSelect={setContact} required label="Primary contact" />
      <Field label="Deal name" required>
        <TextInput value={form.name} onChange={(event) => update("name", event.target.value)} required />
      </Field>
      <div className="form-grid">
        <Field label={`Amount (${user?.workspace?.currency ?? "USD"})`} required>
          <TextInput type="number" min={0} step={100} value={form.amount} onChange={(event) => update("amount", event.target.value)} required />
        </Field>
        <Field label="Close date" required>
          <TextInput type="date" value={form.closeDate} onChange={(event) => update("closeDate", event.target.value)} required />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Stage">
          <Select value={form.stageId} onChange={(event) => update("stageId", event.target.value)}>
            {pipeline?.stages.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.probability}%)
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select value={form.priority} onChange={(event) => update("priority", event.target.value)}>
            {meta.priorities.map((priority) => (
              <option key={priority} value={priority}>
                {priority}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {stage?.isClosedLost ? (
        <Field label="Lost reason" required>
          <Select value={form.lostReason} onChange={(event) => update("lostReason", event.target.value)} required>
            <option value="">Choose a reason</option>
            {meta.lostReasons.map((reason) => (
              <option key={reason} value={reason}>
                {reason}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <div className="form-grid">
        <Field label="Deal owner">
          <Select value={form.ownerId} onChange={(event) => update("ownerId", event.target.value)}>
            {meta.users.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Company">
          <Select value={form.companyId} onChange={(event) => update("companyId", event.target.value)}>
            <option value="">No company</option>
            {meta.companies.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Description">
        <TextArea value={form.description} onChange={(event) => update("description", event.target.value)} />
      </Field>
      {error ? <div className="danger-box">{error}</div> : null}
      <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Create deal
        </Button>
      </div>
    </form>
  );
}

export function TicketForm({ onSaved, onCancel }: FormProps) {
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const [contact, setContact] = useState<Contact | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "",
    description: "",
    status: "New",
    priority: "Medium",
    source: "Form",
    category: "General inquiry",
    ownerId: user?.id ?? "",
  });
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      if (!contact) throw new Error("Choose the contact this ticket belongs to.");
      const data = await api.post<{ record: unknown }>("/tickets", {
        ...form,
        primaryContactId: contact.id,
        companyId: contact.companyId ?? null,
        ownerId: form.ownerId || user?.id,
      });
      toast.success("Ticket created.");
      onSaved(data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the ticket.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ContactPicker selected={contact} onSelect={setContact} required />
      <Field label="Ticket name" required>
        <TextInput value={form.name} onChange={(event) => update("name", event.target.value)} required autoFocus />
      </Field>
      <div className="form-grid">
        <Field label="Status">
          <Select value={form.status} onChange={(event) => update("status", event.target.value)}>
            {["New", "Waiting on contact", "Waiting on us", "Closed"].map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select value={form.priority} onChange={(event) => update("priority", event.target.value)}>
            {meta.priorities.map((priority) => (
              <option key={priority} value={priority}>
                {priority}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Source">
          <Select value={form.source} onChange={(event) => update("source", event.target.value)}>
            {["Email", "Chat", "Phone", "Form"].map((source) => (
              <option key={source} value={source}>
                {source}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Category">
          <Select value={form.category} onChange={(event) => update("category", event.target.value)}>
            {["Product issue", "Billing issue", "Feature request", "General inquiry"].map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Ticket owner">
        <Select value={form.ownerId} onChange={(event) => update("ownerId", event.target.value)}>
          {meta.users.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Description">
        <TextArea value={form.description} onChange={(event) => update("description", event.target.value)} />
      </Field>
      {error ? <div className="danger-box">{error}</div> : null}
      <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Create ticket
        </Button>
      </div>
    </form>
  );
}

export function TaskForm({ onSaved, onCancel, defaultContact }: FormProps & { defaultContact?: Contact | null }) {
  const toast = useToast();
  const { user } = useAuth();
  const { meta } = useMeta();
  const [contact, setContact] = useState<Contact | null>(defaultContact ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: "",
    dueDate: localDateInput(new Date()),
    dueTime: "09:00",
    type: "To-do",
    priority: "Medium",
    queueId: "",
    assigneeId: user?.id ?? "",
    notes: "",
  });
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const data = await api.post<{ record: unknown }>("/tasks", {
        ...form,
        dueDate: toIsoFromDateInput(form.dueDate),
        contactId: contact?.id ?? null,
        companyId: contact?.companyId ?? null,
        assigneeId: form.assigneeId || user?.id,
        queueId: form.queueId || null,
      });
      toast.success("Task created.");
      onSaved(data.record);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the task.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Task title" required>
        <TextInput value={form.title} onChange={(event) => update("title", event.target.value)} required autoFocus />
      </Field>
      <div className="form-grid">
        <Field label="Due date" required>
          <TextInput type="date" value={form.dueDate} onChange={(event) => update("dueDate", event.target.value)} required />
        </Field>
        <Field label="Time">
          <TextInput type="time" value={form.dueTime} onChange={(event) => update("dueTime", event.target.value)} />
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Task type">
          <Select value={form.type} onChange={(event) => update("type", event.target.value)}>
            {["Call", "Email", "To-do"].map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select value={form.priority} onChange={(event) => update("priority", event.target.value)}>
            {meta.priorities.map((priority) => (
              <option key={priority} value={priority}>
                {priority}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="form-grid">
        <Field label="Queue">
          <Select value={form.queueId} onChange={(event) => update("queueId", event.target.value)}>
            <option value="">No queue</option>
            {meta.queues.map((queue) => (
              <option key={queue.id} value={queue.id}>
                {queue.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Assigned to">
          <Select value={form.assigneeId} onChange={(event) => update("assigneeId", event.target.value)}>
            {meta.users.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ContactPicker selected={contact} onSelect={setContact} label="Associated contact" />
      <Field label="Notes">
        <TextArea value={form.notes} onChange={(event) => update("notes", event.target.value)} />
      </Field>
      {error ? <div className="danger-box">{error}</div> : null}
      <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Create task
        </Button>
      </div>
    </form>
  );
}

export function AssignDialog({
  open,
  title = "Assign owner",
  onClose,
  onAssign,
  saving,
}: {
  open: boolean;
  title?: string;
  onClose: () => void;
  onAssign: (ownerId: string) => void;
  saving?: boolean;
}) {
  const { meta } = useMeta();
  const [ownerId, setOwnerId] = useState(meta.users[0]?.id ?? "");
  return (
    <div className={`modal-wrap ${open ? "" : ""}`} style={{ display: open ? undefined : "none" }} aria-hidden={!open}>
      <div className="modal narrow">
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button type="button" className="icon-btn" style={{ color: "#fff" }} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">
          <Field label="Owner">
            <Select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
              {meta.users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="modal-footer">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => onAssign(ownerId)}>
            Assign
          </Button>
        </div>
      </div>
    </div>
  );
}

export function FollowUpBanner({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  return (
    <div className="success-box row-between" style={{ marginBottom: 12 }}>
      <span>Task completed. Create a follow-up task due {addBusinessDays(3)}?</span>
      <span className="inline" style={{ gap: 8 }}>
        <Button size="sm" variant="primary" onClick={onCreate}>
          Create follow-up
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Not now
        </Button>
      </span>
    </div>
  );
}
