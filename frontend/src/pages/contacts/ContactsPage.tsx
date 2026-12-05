import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Plus, Trash2, UserCog, UserRound, Users } from "lucide-react";
import { ObjectIndex, type BulkAction, type IndexColumn, type IndexFilter } from "../../components/ObjectIndex";
import { Drawer, Avatar, Badge, Button, ConfirmDialog, Field, Modal, Select, TextInput } from "../../components/ui";
import { AssignDialog, ContactForm } from "../../components/forms";
import { api, qs } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useMeta } from "../../lib/meta";
import { useToast } from "../../lib/toast";
import { formatDate, formatRelativeActivity, fullName } from "../../lib/format";
import type { Contact, Sequence } from "../../types";

export default function ContactsPage() {
  useTitle("Contacts");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { meta } = useMeta();
  const [createOpen, setCreateOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editValues, setEditValues] = useState({ lifecycleStage: "Lead", leadStatus: "New" });
  const [taskValues, setTaskValues] = useState({ title: "Follow up with the homeowner", dueDate: new Date().toISOString().slice(0, 10), assigneeId: "" });
  const [sequenceId, setSequenceId] = useState("");
  const [dupesOpen, setDupesOpen] = useState(false);
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});
  const sequences = useApi<{ sequences: Sequence[] }>("/sequences");
  const duplicates = useApi<{
    groups: {
      email: string;
      contacts: { id: string; firstName: string; lastName: string; email: string; primaryCompany?: { name: string } | null }[];
    }[];
    total: number;
  }>(dupesOpen ? "/contacts/duplicates" : null);

  useEffect(() => {
    if (!duplicates.data) return;
    setMergeTargets((current) => {
      const next = { ...current };
      for (const group of duplicates.data?.groups ?? []) {
        if (!next[group.email]) next[group.email] = group.contacts[0]?.id ?? "";
      }
      return next;
    });
  }, [duplicates.data]);

  useEffect(() => {
    if (params.get("create") === "contact") {
      setCreateOpen(true);
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mergeGroup = async (group: { email: string; contacts: { id: string }[] }) => {
    const targetId = mergeTargets[group.email] ?? group.contacts[0]?.id;
    if (!targetId) return;
    const sources = group.contacts.filter((contact) => contact.id !== targetId);
    if (!sources.length) return;
    setBusy(true);
    try {
      for (const source of sources) {
        await api.post(`/contacts/${source.id}/merge`, { targetId });
      }
      toast.success(`Merged ${sources.length} duplicate${sources.length === 1 ? "" : "s"} into the selected contact.`);
      setDupesOpen(false);
      setMergeTargets({});
      setReloadKey((value) => value + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not merge those contacts.");
    } finally {
      setBusy(false);
    }
  };

  const runBulk = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post("/contacts/bulk", { action, ids: bulkIds, payload });
      toast.success(action === "delete" ? "Contacts deleted." : "Contacts updated.");
      setAssignOpen(false);
      setEditOpen(false);
      setDeleteOpen(false);
      setTasksOpen(false);
      setEnrollOpen(false);
      setBulkIds([]);
      setReloadKey((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That bulk action failed.");
    } finally {
      setBusy(false);
    }
  };

  const columns: IndexColumn<Contact>[] = [
    {
      key: "name",
      label: "Name",
      sortKey: "name",
      render: (row) => (
        <div className="inline" style={{ gap: 8 }}>
          <Avatar name={`${row.firstName} ${row.lastName}`} size={26} />
          <span className="cell-strong">
            {row.firstName} {row.lastName}
          </span>
        </div>
      ),
    },
    { key: "email", label: "Email", sortKey: "email", render: (row) => <span className="truncate-cell">{row.email}</span> },
    { key: "phone", label: "Phone number", sortKey: "phone", render: (row) => <span className="nowrap">{row.phone ?? "--"}</span> },
    {
      key: "owner",
      label: "Contact owner",
      sortKey: "owner",
      render: (row) => (
        <span className="owner-cell">
          <Avatar name={row.owner?.name ?? "--"} size={22} />
          <span className="truncate">{row.owner?.name ?? "--"}</span>
        </span>
      ),
    },
    {
      key: "company",
      label: "Primary company",
      sortKey: "company",
      render: (row) => row.primaryCompany?.name ?? <span className="muted">--</span>,
    },
    {
      key: "lastActivity",
      label: "Last activity date",
      sortKey: "lastActivity",
      render: (row) => <span className="nowrap muted">{row.lastActivityAt ? formatDate(row.lastActivityAt) : "--"}</span>,
    },
    {
      key: "leadStatus",
      label: "Lead status",
      sortKey: "leadStatus",
      render: (row) => <Badge tone={row.leadStatus === "Open deal" ? "success" : "warning"}>{row.leadStatus}</Badge>,
    },
    {
      key: "lifecycleStage",
      label: "Lifecycle stage",
      sortKey: "lifecycleStage",
      render: (row) => <Badge tone="info">{row.lifecycleStage}</Badge>,
    },
    {
      key: "createDate",
      label: "Create date",
      sortKey: "createDate",
      render: (row) => <span className="nowrap muted">{formatDate(row.createdAt)}</span>,
    },
  ];

  const filters: IndexFilter[] = [
    { key: "ownerId", label: "Owner", options: meta.users.map((user) => ({ value: user.id, label: user.name })) },
    {
      key: "lifecycleStage",
      label: "Lifecycle stage",
      options: meta.lifecycleStages.map((stage) => ({ value: stage, label: stage })),
    },
    { key: "leadStatus", label: "Lead status", options: meta.leadStatuses.map((status) => ({ value: status, label: status })) },
    {
      key: "isHomeowner",
      label: "Contact type",
      options: [
        { value: "true", label: "Homeowners" },
        { value: "false", label: "Company contacts" },
      ],
    },
  ];

  const bulkActions: BulkAction<Contact>[] = [
    { key: "assign", label: "Assign", icon: <UserCog size={14} />, onClick: (ids) => { setBulkIds(ids); setAssignOpen(true); } },
    { key: "edit", label: "Edit", onClick: (ids) => { setBulkIds(ids); setEditOpen(true); } },
    {
      key: "tasks",
      label: "Create tasks",
      onClick: (ids) => {
        setBulkIds(ids);
        setTaskValues((current) => ({ ...current, assigneeId: meta.users[0]?.id ?? "" }));
        setTasksOpen(true);
      },
    },
    {
      key: "enroll",
      label: "Enroll in sequence",
      onClick: (ids) => {
        setBulkIds(ids);
        setEnrollOpen(true);
      },
    },
    {
      key: "export",
      label: "Export",
      onClick: (ids) => {
        void api.download(`/contacts/export${qs({ ids: ids.join(",") })}`, "moonlight-contacts.csv");
      },
    },
    { key: "delete", label: "Delete", danger: true, icon: <Trash2 size={14} />, onClick: (ids) => { setBulkIds(ids); setDeleteOpen(true); } },
  ];

  return (
    <>
      <ObjectIndex<Contact>
        key={reloadKey}
        objectType="contact"
        title="Contacts"
        totalLabel="records"
        titleIcon={<Users size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />}
        endpoint="/contacts"
        columns={columns}
        filters={filters}
        defaultSort="lastActivity"
        defaultDir="desc"
        createLabel="Create contact"
        onCreate={() => setCreateOpen(true)}
        onImport={() => navigate("/import/new")}
        onRowClick={() => undefined}
        onOpenRecord={(row) => `/contacts/${row.id}`}
        rowLabel={(row) => fullName(row)}
        rowSubtitle={(row) => row.email}
        columnsStorageKey="contacts"
        headerExtras={
          <Button variant="ghost" size="sm" onClick={() => setDupesOpen(true)}>
            Find duplicates
          </Button>
        }
        bulkActions={bulkActions}
        emptyTitle="No contacts yet"
        renderPreview={(row) => (
          <div className="stack gap-12">
            <div className="inline" style={{ gap: 12 }}>
              <Avatar name={`${row.firstName} ${row.lastName}`} size={46} />
              <div>
                <div className="strong">{fullName(row)}</div>
                <div className="small muted">{row.title ?? (row.isHomeowner ? "Homeowner" : "Contact")}</div>
              </div>
            </div>
            <div className="detail-grid">
              <div>
                <div className="detail-item-label">Email</div>
                <div className="detail-item-value">
                  <a href={`mailto:${row.email}`}>{row.email}</a>
                </div>
              </div>
              <div>
                <div className="detail-item-label">Phone</div>
                <div className="detail-item-value">{row.phone ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Primary company</div>
                <div className="detail-item-value">{row.primaryCompany?.name ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Owner</div>
                <div className="detail-item-value">{row.owner?.name ?? "--"}</div>
              </div>
              <div>
                <div className="detail-item-label">Lifecycle stage</div>
                <div className="detail-item-value">{row.lifecycleStage}</div>
              </div>
              <div>
                <div className="detail-item-label">Lead status</div>
                <div className="detail-item-value">{row.leadStatus}</div>
              </div>
              <div>
                <div className="detail-item-label">City</div>
                <div className="detail-item-value">
                  {row.city}, {row.state}
                </div>
              </div>
              <div>
                <div className="detail-item-label">Last activity</div>
                <div className="detail-item-value">{formatRelativeActivity(row.lastActivityAt)}</div>
              </div>
            </div>
          </div>
        )}
        renderMobileCard={(row) => (
          <div>
            <div className="mobile-card-top">
              <div>
                <div className="mobile-card-name">
                  {row.firstName} {row.lastName}
                </div>
                <div className="mobile-card-sub">{row.email}</div>
              </div>
              <Badge tone="info">{row.lifecycleStage}</Badge>
            </div>
            <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
              <Badge tone="neutral">{row.owner?.name ?? "Unassigned"}</Badge>
              {row.primaryCompany ? <Badge tone="outline">{row.primaryCompany.name}</Badge> : null}
              <span className="tiny muted">{row.phone ?? "No phone"}</span>
            </div>
          </div>
        )}
      />

      <Drawer open={createOpen} title="Create contact" subtitle="Add a person to your workspace" onClose={() => setCreateOpen(false)} wide>
        <ContactForm
          onCancel={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            setReloadKey((value) => value + 1);
          }}
        />
      </Drawer>

      <AssignDialog
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        saving={busy}
        onAssign={(ownerId) => void runBulk("assign", { ownerId })}
      />

      <Modal
        open={editOpen}
        title="Edit contacts"
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void runBulk("edit", editValues)}>
              Save changes
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Lifecycle stage">
            <Select
              value={editValues.lifecycleStage}
              onChange={(event) => setEditValues({ ...editValues, lifecycleStage: event.target.value })}
            >
              {meta.lifecycleStages.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Lead status">
            <Select value={editValues.leadStatus} onChange={(event) => setEditValues({ ...editValues, leadStatus: event.target.value })}>
              {meta.leadStatuses.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>

      <Modal
        open={tasksOpen}
        title="Create follow-up tasks"
        onClose={() => setTasksOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setTasksOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void runBulk("create_tasks", { ...taskValues, type: "Email", priority: "Medium" })}>
              Create {bulkIds.length} tasks
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Task title">
            <TextInput value={taskValues.title} onChange={(event) => setTaskValues({ ...taskValues, title: event.target.value })} />
          </Field>
          <Field label="Due date">
            <TextInput type="date" value={taskValues.dueDate} onChange={(event) => setTaskValues({ ...taskValues, dueDate: event.target.value })} />
          </Field>
          <Field label="Assigned to">
            <Select value={taskValues.assigneeId} onChange={(event) => setTaskValues({ ...taskValues, assigneeId: event.target.value })}>
              {meta.users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>

      <Modal
        open={enrollOpen}
        title="Enroll in sequence"
        onClose={() => setEnrollOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEnrollOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!sequenceId}
              onClick={() => void runBulk("enroll", { sequenceId })}
            >
              Enroll {bulkIds.length} contacts
            </Button>
          </>
        }
      >
        <Field label="Sequence">
          <Select value={sequenceId} onChange={(event) => setSequenceId(event.target.value)}>
            <option value="">Choose a sequence</option>
            {(sequences.data?.sequences ?? []).map((sequence) => (
              <option key={sequence.id} value={sequence.id}>
                {sequence.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="info-box" style={{ marginTop: 10 }}>
          Sequence emails go to the outbox and send through a configured mailbox, or wait for approval.
        </div>
      </Modal>

      <Modal
        open={dupesOpen}
        title="Duplicate contacts"
        subtitle="Contacts with the same email address. Choose the record to keep, then merge the rest into it."
        onClose={() => setDupesOpen(false)}
        size="lg"
      >
        <div className="stack gap-12">
          {duplicates.loading ? <div className="small muted">Looking for duplicates…</div> : null}
          {!duplicates.loading && !(duplicates.data?.groups.length ?? 0) ? (
            <div className="small muted">No duplicate contacts found.</div>
          ) : null}
          {(duplicates.data?.groups ?? []).map((group) => (
            <div key={group.email} className="settings-card" style={{ padding: 12 }}>
              <div className="row-between wrap" style={{ gap: 8 }}>
                <div>
                  <div className="strong">{group.email}</div>
                  <div className="tiny muted">{group.contacts.length} contacts share this address</div>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  onClick={() => void mergeGroup(group)}
                >
                  Merge into selected
                </Button>
              </div>
              <div className="stack gap-6" style={{ marginTop: 10 }}>
                {group.contacts.map((contact) => (
                  <label key={contact.id} className="inline" style={{ gap: 8, cursor: "pointer" }}>
                    <input
                      type="radio"
                      name={`merge-${group.email}`}
                      checked={(mergeTargets[group.email] ?? group.contacts[0]?.id) === contact.id}
                      onChange={() => setMergeTargets((current) => ({ ...current, [group.email]: contact.id }))}
                    />
                    <Avatar name={`${contact.firstName} ${contact.lastName}`} size={24} />
                    <span className="small">
                      {contact.firstName} {contact.lastName}
                    </span>
                    <span className="tiny muted">{contact.primaryCompany?.name ?? "No company"}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete ${bulkIds.length} contact${bulkIds.length === 1 ? "" : "s"}?`}
        message="The records will be removed from lists and reports. Their timeline history is retained in the database."
        confirmLabel="Delete contacts"
        loading={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void runBulk("delete", {})}
      />
    </>
  );
}
