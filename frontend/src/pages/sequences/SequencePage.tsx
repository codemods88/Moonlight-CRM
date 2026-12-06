import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Copy,
  Mail,
  MoreHorizontal,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  Dropdown,
  ErrorState,
  Field,
  IconButton,
  LoadingState,
  Modal,
  Select,
  TextArea,
  TextInput,
} from "../../components/ui";
import { ContactPicker } from "../../components/forms";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { MailOperationsGate } from "../../components/MailOperationsGate";
import { useApi, useTitle } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { formatDate, fullName } from "../../lib/format";
import { TOKENS } from "../../lib/richText";
import type { Contact, Enrollment, Sequence, SequenceStep } from "../../types";

type Detail = Sequence & { enrollments: Enrollment[] };

const STEP_LABELS: Record<string, string> = {
  automated_email: "Automated email",
  manual_email: "Manual email task",
  call_task: "Call task",
  general_task: "General task",
};

const TABS = [
  { key: "performance", label: "Performance" },
  { key: "enrollments", label: "Enrollments" },
  { key: "steps", label: "Steps" },
  { key: "settings", label: "Settings" },
];

function TokenText({ text }: { text: string }) {
  const parts = text.split(/(\{\{[^}]+\}\})/g);
  return (
    <>
      {parts.map((part, index) => {
        if (!part.startsWith("{{")) return <span key={index}>{part}</span>;
        const known = TOKENS.some((token) => token.token === part);
        return (
          <span key={index} className={`token ${known ? "" : "missing"}`} title={known ? part : `${part} is not a supported token`}>
            {part}
          </span>
        );
      })}
    </>
  );
}

function parseSettings(raw: string | null | undefined): { sendWindow: string; timezone: string } {
  try {
    const parsed = JSON.parse(raw ?? "{}") as { sendWindow?: string; timezone?: string };
    return {
      sendWindow: parsed.sendWindow ?? "9:00–17:00 PT",
      timezone: parsed.timezone ?? "America/Los_Angeles",
    };
  } catch {
    return { sendWindow: "9:00–17:00 PT", timezone: "America/Los_Angeles" };
  }
}

export default function SequencePage() {
  const { entitlements } = useAuth();
  if (!entitlements.includes("mail.operations")) return <MailOperationsGate title="Sequences" />;
  return <SequenceContent />;
}

function SequenceContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload } = useApi<{ sequence: Detail }>(id ? `/sequences/${id}` : null);
  const sequence = data?.sequence;
  useTitle(sequence?.name ?? "Sequence");

  const [tab, setTab] = useState("performance");
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [deleteStep, setDeleteStep] = useState<SequenceStep | null>(null);
  const [stepOpen, setStepOpen] = useState(false);
  const [editingStep, setEditingStep] = useState<SequenceStep | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [form, setForm] = useState({ name: "", description: "" });
  const [settingsForm, setSettingsForm] = useState({
    name: "",
    description: "",
    status: "paused",
    sendWindow: "9:00–17:00 PT",
    timezone: "America/Los_Angeles",
  });
  const [stepForm, setStepForm] = useState({
    type: "automated_email",
    delayDays: "0",
    subject: "",
    body: "",
    taskTitle: "",
    notes: "",
  });

  useEffect(() => {
    if (!sequence) return;
    const settings = parseSettings(sequence.settings);
    setSettingsForm({
      name: sequence.name,
      description: sequence.description ?? "",
      status: sequence.status,
      sendWindow: settings.sendWindow,
      timezone: settings.timezone,
    });
  }, [sequence]);

  if (loading && !data) return <LoadingState label="Loading sequence" />;
  if (error || !sequence) {
    return (
      <div className="page">
        <ErrorState message={error ?? "That sequence could not be found."} onRetry={reload} />
        <div style={{ textAlign: "center" }}>
          <Link to="/sequences" className="btn btn-outline">
            Back to sequences
          </Link>
        </div>
      </div>
    );
  }

  const performance = sequence.performance;
  const steps = sequence.steps ?? [];
  const enrollments = sequence.enrollments ?? [];

  const patchSequence = async (payload: Record<string, unknown>, message: string) => {
    setBusy(true);
    try {
      await api.patch(`/sequences/${sequence.id}`, payload);
      toast.success(message);
      setRenameOpen(false);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the sequence.");
    } finally {
      setBusy(false);
    }
  };

  const cloneSequence = async () => {
    try {
      const result = await api.post<{ sequence: Sequence }>(`/sequences/${sequence.id}/clone`, {});
      toast.success("Sequence cloned.");
      navigate(`/sequences/${result.sequence.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not clone the sequence.");
    }
  };

  const removeSequence = async () => {
    setBusy(true);
    try {
      await api.del(`/sequences/${sequence.id}`);
      toast.success("Sequence deleted.");
      navigate("/sequences");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the sequence.");
    } finally {
      setBusy(false);
    }
  };

  const changeEnrollment = async (enrollment: Enrollment, status: string) => {
    try {
      await api.patch(`/enrollments/${enrollment.id}`, { status });
      toast.success(`Enrollment marked ${status}.`);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update the enrollment.");
    }
  };

  const processDueSteps = async () => {
    setProcessing(true);
    try {
      const result = await api.post<{ advanced: number; completed: number; enrollments: number }>(
        `/sequences/${sequence.id}/advance`,
        {},
      );
      if (result.advanced === 0) {
        toast.info("No sequence steps are due yet.");
      } else {
        toast.success(
          `Processed ${result.advanced} due step${result.advanced === 1 ? "" : "s"}${
            result.completed ? ` · ${result.completed} enrollment${result.completed === 1 ? "" : "s"} completed` : ""
          }.`,
        );
      }
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not process due steps.");
    } finally {
      setProcessing(false);
    }
  };

  const enrollContact = async () => {
    if (!contact) return;
    setBusy(true);
    try {
      const result = await api.post<{ created: number }>(`/sequences/${sequence.id}/enroll`, { contactIds: [contact.id] });
      toast.success(result.created ? "Contact enrolled." : "That contact is already enrolled.");
      setEnrollOpen(false);
      setContact(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not enroll the contact.");
    } finally {
      setBusy(false);
    }
  };

  const saveStep = async () => {
    setBusy(true);
    try {
      const payload = {
        type: stepForm.type,
        delayDays: Number(stepForm.delayDays) || 0,
        subject: stepForm.subject,
        body: stepForm.body,
        taskTitle: stepForm.taskTitle,
        notes: stepForm.notes,
      };
      if (editingStep) {
        await api.patch(`/sequences/${sequence.id}/steps/${editingStep.id}`, payload);
        toast.success("Step updated.");
      } else {
        await api.post(`/sequences/${sequence.id}/steps`, payload);
        toast.success("Step added.");
      }
      setStepOpen(false);
      setEditingStep(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the step.");
    } finally {
      setBusy(false);
    }
  };

  const removeStep = async () => {
    if (!deleteStep) return;
    setBusy(true);
    try {
      await api.del(`/sequences/${sequence.id}/steps/${deleteStep.id}`);
      toast.success("Step removed.");
      setDeleteStep(null);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the step.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <Link to="/sequences" className="record-back">
        <ArrowLeft size={15} strokeWidth={1.75} /> Sequences
      </Link>

      <div className="page-header">
        <div>
          <div className="inline" style={{ gap: 8 }}>
            <h1 className="page-title">{sequence.name}</h1>
            <Badge tone={sequence.status === "active" ? "success" : "warning"} dot>
              {sequence.status === "active" ? "Active" : "Paused"}
            </Badge>
          </div>
          <div className="page-subtitle">{sequence.description || "No description yet."}</div>
        </div>
        <div className="page-actions">
          <Button
            variant="outline"
            icon={<RefreshCw size={15} strokeWidth={1.75} />}
            loading={processing}
            disabled={sequence.status !== "active"}
            title={sequence.status === "active" ? "Log the next due step for each active enrollment" : "Activate the sequence to process steps"}
            onClick={() => void processDueSteps()}
          >
            Process due steps
          </Button>
          <Button variant="primary" icon={<UserPlus size={15} strokeWidth={1.75} />} onClick={() => setEnrollOpen(true)}>
            Enroll contacts
          </Button>
          <Button
            variant="outline"
            icon={sequence.status === "active" ? <Pause size={15} strokeWidth={1.75} /> : <Play size={15} strokeWidth={1.75} />}
            loading={busy}
            onClick={() => void patchSequence({ status: sequence.status === "active" ? "paused" : "active" }, sequence.status === "active" ? "Sequence paused." : "Sequence activated.")}
          >
            {sequence.status === "active" ? "Pause" : "Activate"}
          </Button>
          <Dropdown
            width={210}
            trigger={(_open, toggle) => (
              <IconButton label="Sequence actions" onClick={toggle}>
                <MoreHorizontal size={18} strokeWidth={1.75} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setForm({ name: sequence.name, description: sequence.description ?? "" });
                    setRenameOpen(true);
                    close();
                  }}
                >
                  <Pencil size={15} strokeWidth={1.75} /> Rename
                </button>
                <button type="button" className="menu-item" onClick={() => { void cloneSequence(); close(); }}>
                  <Copy size={15} strokeWidth={1.75} /> Clone
                </button>
                <div className="menu-sep" />
                <button type="button" className="menu-item danger" onClick={() => { setDeleteOpen(true); close(); }}>
                  <Trash2 size={15} strokeWidth={1.75} /> Delete
                </button>
              </>
            )}
          </Dropdown>
        </div>
      </div>

      <div className="warning-box" style={{ marginBottom: 16 }}>
        Sequence emails are simulation-only. Every step is logged, never sent, and no external email provider is connected.
      </div>

      <div className="tabs" style={{ marginBottom: 16 }}>
        {TABS.map((item) => (
          <button key={item.key} type="button" className={`tab ${tab === item.key ? "active" : ""}`} onClick={() => setTab(item.key)}>
            {item.label}
            {item.key === "steps" ? <span className="count">{steps.length}</span> : null}
            {item.key === "enrollments" ? <span className="count">{enrollments.length}</span> : null}
          </button>
        ))}
      </div>

      {tab === "performance" ? (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginBottom: 16 }}>
            {[
              { label: "Total enrollments", value: performance?.total ?? 0 },
              { label: "Active", value: performance?.active ?? 0 },
              { label: "Completed", value: performance?.completed ?? 0 },
              { label: "Paused", value: performance?.paused ?? 0 },
              { label: "Unenrolled", value: performance?.unenrolled ?? 0 },
              { label: "Completion rate", value: `${performance?.completionRate ?? 0}%` },
            ].map((item) => (
              <div key={item.label} className="kpi">
                <div className="kpi-label">{item.label}</div>
                <div className="kpi-value">{item.value}</div>
              </div>
            ))}
          </div>
          <div className="card card-pad">
            <div className="section-title" style={{ marginBottom: 6 }}>
              How this sequence performs
            </div>
            <p className="small muted">
              Completion rate is completed enrollments divided by all enrollments for this cadence. Statistics are calculated from the
              enrollment records in the database — no sample numbers are displayed.
            </p>
            <div style={{ height: 10, background: "var(--tertiary)", borderRadius: 5, marginTop: 12, overflow: "hidden" }}>
              <div
                style={{
                  width: `${Math.min(100, performance?.completionRate ?? 0)}%`,
                  height: "100%",
                  background: "var(--success)",
                  borderRadius: 5,
                }}
              />
            </div>
            <div className="tiny muted" style={{ marginTop: 6 }}>
              {performance?.completed ?? 0} of {performance?.total ?? 0} enrollments completed
            </div>
          </div>
        </>
      ) : null}

      {tab === "enrollments" ? (
        <div className="card" style={{ overflow: "hidden" }}>
          <div className="card-header">
            <span className="panel-title">Enrolled contacts</span>
            <Button size="sm" variant="outline" icon={<UserPlus size={14} strokeWidth={1.75} />} onClick={() => setEnrollOpen(true)}>
              Enroll
            </Button>
          </div>
          {enrollments.length === 0 ? (
            <div className="empty-state">
              <h3>No contacts enrolled</h3>
              <p>Enroll a contact to start tracking this cadence.</p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table" style={{ minWidth: 760 }}>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Status</th>
                    <th>Current step</th>
                    <th>Enrolled</th>
                    <th>Last activity</th>
                    <th style={{ width: 200 }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {enrollments.map((enrollment) => (
                    <tr key={enrollment.id} style={{ cursor: "default" }}>
                      <td>
                        {enrollment.contact ? (
                          <Link to={`/contacts/${enrollment.contact.id}`} className="inline" style={{ gap: 8 }}>
                            <Avatar name={fullName(enrollment.contact)} size={24} />
                            <span>
                              <span style={{ display: "block", fontWeight: 500 }}>{fullName(enrollment.contact)}</span>
                              <span className="tiny muted">{enrollment.contact.email}</span>
                            </span>
                          </Link>
                        ) : (
                          "--"
                        )}
                      </td>
                      <td>
                        <Badge tone={enrollment.status === "active" ? "success" : enrollment.status === "paused" ? "warning" : "neutral"}>
                          {enrollment.status}
                        </Badge>
                      </td>
                      <td>
                        {enrollment.currentStep} of {steps.length}
                      </td>
                      <td className="muted">{formatDate(enrollment.enrolledAt)}</td>
                      <td className="muted">{enrollment.lastActivityAt ? formatDate(enrollment.lastActivityAt) : "--"}</td>
                      <td>
                        <div className="inline" style={{ gap: 4 }}>
                          {enrollment.status === "active" ? (
                            <Button size="sm" variant="ghost" onClick={() => void changeEnrollment(enrollment, "paused")}>
                              Pause
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => void changeEnrollment(enrollment, "active")}>
                              Resume
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => void changeEnrollment(enrollment, "unenrolled")}>
                            Unenroll
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab === "steps" ? (
        <div className="card card-pad">
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div>
              <div className="section-title">Sequence steps</div>
              <div className="tiny muted">Steps run in order. Email steps go to the outbox and send through a configured mailbox, or wait for approval.</div>
            </div>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} strokeWidth={2} />}
              onClick={() => {
                setEditingStep(null);
                setStepForm({ type: "automated_email", delayDays: "0", subject: "", body: "", taskTitle: "", notes: "" });
                setStepOpen(true);
              }}
            >
              Add step
            </Button>
          </div>

          {steps.length === 0 ? (
            <div className="empty-state">
              <h3>No steps yet</h3>
              <p>Add an email or task step to build the cadence.</p>
            </div>
          ) : (
            <div className="sequence-steps">
              {steps.map((step) => (
                <div key={step.id} className="sequence-step">
                  <span className="step-index">{step.order}</span>
                  <div className="step-body">
                    <div className="row-between" style={{ alignItems: "flex-start" }}>
                      <div>
                        <div className="step-subject">
                          {step.subject ? <TokenText text={step.subject} /> : <span className="token missing">Missing subject</span>}
                        </div>
                        <div className="tiny muted" style={{ marginTop: 2 }}>
                          {STEP_LABELS[step.type] ?? step.type} · Day {step.delayDays}
                          {step.taskTitle ? ` · ${step.taskTitle}` : ""}
                        </div>
                      </div>
                      <div className="inline" style={{ gap: 2 }}>
                        <IconButton
                          label="Edit step"
                          onClick={() => {
                            setEditingStep(step);
                            setStepForm({
                              type: step.type,
                              delayDays: String(step.delayDays),
                              subject: step.subject ?? "",
                              body: step.body ?? "",
                              taskTitle: step.taskTitle ?? "",
                              notes: step.notes ?? "",
                            });
                            setStepOpen(true);
                          }}
                        >
                          <Pencil size={14} strokeWidth={1.75} />
                        </IconButton>
                        <IconButton label="Delete step" onClick={() => setDeleteStep(step)}>
                          <Trash2 size={14} strokeWidth={1.75} />
                        </IconButton>
                      </div>
                    </div>
                    {step.body ? (
                      <div className="step-preview">
                        <TokenText text={step.body} />
                      </div>
                    ) : null}
                    {step.notes ? <div className="tiny muted" style={{ marginTop: 4 }}>{step.notes}</div> : null}
                    <div className="inline" style={{ gap: 6, marginTop: 6 }}>
                      {step.type.includes("email") ? (
                        <Badge tone="info">
                          <Mail size={11} strokeWidth={1.75} /> Logged only
                        </Badge>
                      ) : null}
                      {step.type === "call_task" ? (
                        <Badge tone="outline">
                          <Phone size={11} strokeWidth={1.75} /> Call task
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {tab === "settings" ? (
        <div className="card card-pad" style={{ maxWidth: 640 }}>
          <div className="section-title" style={{ marginBottom: 12 }}>
            <Settings2 size={15} strokeWidth={1.75} /> Sequence settings
          </div>
          <div className="form-stack">
            <Field label="Sequence name">
              <TextInput value={settingsForm.name} onChange={(event) => setSettingsForm({ ...settingsForm, name: event.target.value })} />
            </Field>
            <Field label="Description">
              <TextArea
                value={settingsForm.description}
                onChange={(event) => setSettingsForm({ ...settingsForm, description: event.target.value })}
              />
            </Field>
            <Field label="Status">
              <Select value={settingsForm.status} onChange={(event) => setSettingsForm({ ...settingsForm, status: event.target.value })}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </Select>
            </Field>
            <div className="form-grid">
              <Field label="Send window">
                <TextInput
                  value={settingsForm.sendWindow}
                  onChange={(event) => setSettingsForm({ ...settingsForm, sendWindow: event.target.value })}
                />
              </Field>
              <Field label="Timezone">
                <TextInput
                  value={settingsForm.timezone}
                  onChange={(event) => setSettingsForm({ ...settingsForm, timezone: event.target.value })}
                />
              </Field>
            </div>
            <div className="inline" style={{ justifyContent: "flex-end" }}>
              <Button
                variant="primary"
                loading={busy}
                onClick={() =>
                  void patchSequence(
                    {
                      name: settingsForm.name,
                      description: settingsForm.description,
                      status: settingsForm.status,
                      settings: { sendWindow: settingsForm.sendWindow, timezone: settingsForm.timezone },
                    },
                    "Sequence settings saved.",
                  )
                }
              >
                Save settings
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <Modal
        open={renameOpen}
        title="Rename sequence"
        onClose={() => setRenameOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void patchSequence({ name: form.name, description: form.description }, "Sequence renamed.")}
            >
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

      <Modal
        open={enrollOpen}
        title="Enroll a contact"
        onClose={() => setEnrollOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setEnrollOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={!contact} onClick={() => void enrollContact()}>
              Enroll contact
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <ContactPicker selected={contact} onSelect={setContact} required />
          <div className="info-box">
            <Users size={13} strokeWidth={1.75} /> Enrolled contacts follow this cadence. Email steps use the workspace mailbox.
          </div>
        </div>
      </Modal>

      <Modal
        open={stepOpen}
        title={editingStep ? `Edit step ${editingStep.order}` : "Add sequence step"}
        onClose={() => setStepOpen(false)}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setStepOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void saveStep()}>
              {editingStep ? "Save step" : "Add step"}
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <div className="form-grid">
            <Field label="Step type">
              <Select value={stepForm.type} onChange={(event) => setStepForm({ ...stepForm, type: event.target.value })}>
                {Object.entries(STEP_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Delay (days after previous step)">
              <TextInput
                type="number"
                min={0}
                value={stepForm.delayDays}
                onChange={(event) => setStepForm({ ...stepForm, delayDays: event.target.value })}
              />
            </Field>
          </div>
          {stepForm.type.includes("email") ? (
            <>
              <Field label="Subject">
                <TextInput value={stepForm.subject} onChange={(event) => setStepForm({ ...stepForm, subject: event.target.value })} />
              </Field>
              <Field label="Email body">
                <TextArea
                  value={stepForm.body}
                  onChange={(event) => setStepForm({ ...stepForm, body: event.target.value })}
                  style={{ minHeight: 140 }}
                />
              </Field>
              <div className="template-token-bar">
                {TOKENS.map((token) => (
                  <button
                    key={token.token}
                    type="button"
                    className="chip"
                    onClick={() =>
                      setStepForm((current) => ({
                        ...current,
                        body: `${current.body}${token.token}`,
                      }))
                    }
                  >
                    {token.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <Field label="Task title">
                <TextInput value={stepForm.taskTitle} onChange={(event) => setStepForm({ ...stepForm, taskTitle: event.target.value })} />
              </Field>
              <Field label="Notes">
                <TextArea value={stepForm.notes} onChange={(event) => setStepForm({ ...stepForm, notes: event.target.value })} />
              </Field>
            </>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteStep)}
        title="Remove this step?"
        message="The step will be removed from the sequence. Existing enrollments keep their history."
        confirmLabel="Remove step"
        loading={busy}
        onCancel={() => setDeleteStep(null)}
        onConfirm={() => void removeStep()}
      />

      <ConfirmDialog
        open={deleteOpen}
        title="Delete sequence?"
        message={`“${sequence.name}” and its enrollments will be removed. Contact timelines are not affected.`}
        confirmLabel="Delete sequence"
        loading={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void removeSequence()}
      />
    </div>
  );
}
