import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Copy, MoreHorizontal, Pause, Play, Plus, Send, Trash2, Users } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  Dropdown,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  TextArea,
  TextInput,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { MailOperationsGate } from "../../components/MailOperationsGate";
import { useApi, useTitle } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDate } from "../../lib/format";
import type { Sequence } from "../../types";

export default function SequencesPage() {
  const { entitlements } = useAuth();
  if (!entitlements.includes("mail.operations")) return <MailOperationsGate title="Sequences" />;
  return <SequencesContent />;
}

function SequencesContent() {
  useTitle("Sequences");
  const toast = useToast();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi<{ sequences: Sequence[] }>("/sequences");
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Sequence | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Sequence | null>(null);
  const [form, setForm] = useState({ name: "", description: "" });
  const [busy, setBusy] = useState(false);

  const createSequence = async () => {
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      const result = await api.post<{ sequence: Sequence }>("/sequences", form);
      toast.success("Sequence created. It starts paused.");
      setCreateOpen(false);
      setForm({ name: "", description: "" });
      navigate(`/sequences/${result.sequence.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the sequence.");
    } finally {
      setBusy(false);
    }
  };

  const renameSequence = async () => {
    if (!renameTarget || !form.name.trim()) return;
    setBusy(true);
    try {
      await api.patch(`/sequences/${renameTarget.id}`, { name: form.name, description: form.description });
      toast.success("Sequence renamed.");
      setRenameTarget(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rename the sequence.");
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (sequence: Sequence) => {
    try {
      await api.patch(`/sequences/${sequence.id}`, { status: sequence.status === "active" ? "paused" : "active" });
      toast.success(sequence.status === "active" ? "Sequence paused." : "Sequence activated.");
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the sequence status.");
    }
  };

  const cloneSequence = async (sequence: Sequence) => {
    try {
      const result = await api.post<{ sequence: Sequence }>(`/sequences/${sequence.id}/clone`, {});
      toast.success("Sequence cloned.");
      navigate(`/sequences/${result.sequence.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not clone the sequence.");
    }
  };

  const removeSequence = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api.del(`/sequences/${deleteTarget.id}`);
      toast.success("Sequence deleted.");
      setDeleteTarget(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the sequence.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Send size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Sequences
          </h1>
          <div className="page-subtitle">Automated and manual follow-up cadences for your team.</div>
        </div>
        <div className="page-actions">
          <Button variant="primary" icon={<Plus size={16} strokeWidth={2} />} onClick={() => { setForm({ name: "", description: "" }); setCreateOpen(true); }}>
            Create sequence
          </Button>
        </div>
      </div>

      <div className="info-box" style={{ marginBottom: 16 }}>
        Sequence emails are simulation-only. Steps are logged to the contact timeline and are never delivered.
      </div>

      {loading && !data ? (
        <LoadingState label="Loading sequences" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : !data?.sequences.length ? (
        <EmptyState
          title="No sequences yet"
          message="Build a cadence of emails and tasks to follow up consistently."
          action={
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Create sequence
            </Button>
          }
        />
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 16 }}>
          {data.sequences.map((sequence) => {
            const performance = sequence.performance;
            return (
              <div key={sequence.id} className="card sequence-card">
                <div className="row-between" style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <Link to={`/sequences/${sequence.id}`} className="strong" style={{ fontSize: 16 }}>
                      {sequence.name}
                    </Link>
                    <div className="tiny muted" style={{ marginTop: 2 }}>
                      Created {formatDate((sequence as unknown as { createdAt?: string }).createdAt)}
                    </div>
                  </div>
                  <div className="inline" style={{ gap: 4 }}>
                    <Badge tone={sequence.status === "active" ? "success" : "warning"} dot>
                      {sequence.status === "active" ? "Active" : "Paused"}
                    </Badge>
                    <Dropdown
                      width={200}
                      trigger={(_open, toggle) => (
                        <IconButton label={`Actions for ${sequence.name}`} onClick={toggle}>
                          <MoreHorizontal size={17} strokeWidth={1.75} />
                        </IconButton>
                      )}
                    >
                      {(close) => (
                        <>
                          <Link to={`/sequences/${sequence.id}`} className="menu-item" onClick={close}>
                            Open sequence
                          </Link>
                          <button
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              setForm({ name: sequence.name, description: sequence.description ?? "" });
                              setRenameTarget(sequence);
                              close();
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              void toggleStatus(sequence);
                              close();
                            }}
                          >
                            {sequence.status === "active" ? <Pause size={15} strokeWidth={1.75} /> : <Play size={15} strokeWidth={1.75} />}
                            {sequence.status === "active" ? "Pause sequence" : "Activate sequence"}
                          </button>
                          <button
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              void cloneSequence(sequence);
                              close();
                            }}
                          >
                            <Copy size={15} strokeWidth={1.75} /> Clone
                          </button>
                          <div className="menu-sep" />
                          <button
                            type="button"
                            className="menu-item danger"
                            onClick={() => {
                              setDeleteTarget(sequence);
                              close();
                            }}
                          >
                            <Trash2 size={15} strokeWidth={1.75} /> Delete
                          </button>
                        </>
                      )}
                    </Dropdown>
                  </div>
                </div>

                <p className="small muted" style={{ minHeight: 40 }}>
                  {sequence.description || "No description yet."}
                </p>

                <div className="inline wrap" style={{ gap: 6 }}>
                  <Badge tone="outline">{sequence.stepCount ?? sequence.steps?.length ?? 0} steps</Badge>
                  <Badge tone="outline">
                    <Users size={11} strokeWidth={1.75} /> {performance?.total ?? 0} enrolled
                  </Badge>
                </div>

                {performance ? (
                  <div className="seq-stat">
                    <div>
                      <strong>{performance.active}</strong>
                      Active
                    </div>
                    <div>
                      <strong>{performance.completed}</strong>
                      Completed
                    </div>
                    <div>
                      <strong>{performance.paused}</strong>
                      Paused
                    </div>
                    <div>
                      <strong>{performance.completionRate}%</strong>
                      Completion
                    </div>
                  </div>
                ) : null}

                <div className="inline" style={{ gap: 8, marginTop: 4 }}>
                  <Link to={`/sequences/${sequence.id}`} className="btn btn-outline btn-sm">
                    View sequence
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={createOpen}
        title="Create sequence"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void createSequence()}>
              Create sequence
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Sequence name" required>
            <TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoFocus />
          </Field>
          <Field label="Description">
            <TextArea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </Field>
          <div className="info-box">New sequences start paused so you can add steps before enrolling contacts.</div>
        </div>
      </Modal>

      <Modal
        open={Boolean(renameTarget)}
        title="Rename sequence"
        onClose={() => setRenameTarget(null)}
        footer={
          <>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void renameSequence()}>
              Save
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <Field label="Sequence name" required>
            <TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label="Description">
            <TextArea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete sequence?"
        message={`“${deleteTarget?.name ?? ""}” and its enrollments will be removed. Contacts and their timelines are not affected.`}
        confirmLabel="Delete sequence"
        loading={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void removeSequence()}
      />
    </div>
  );
}
