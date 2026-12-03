import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, ListChecks, RotateCcw, SkipForward, Trash2, UserCog, X } from "lucide-react";
import { ObjectIndex, type BulkAction, type IndexColumn, type IndexFilter } from "../components/ObjectIndex";
import { AssignDialog, TaskForm } from "../components/forms";
import { Timeline } from "../components/record/Timeline";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  Drawer,
  ErrorState,
  Field,
  LoadingState,
  Modal,
  Select,
  TextInput,
  priorityTone,
} from "../components/ui";
import { api, qs } from "../lib/api";
import { useApi, useTitle } from "../lib/hooks";
import { useMeta } from "../lib/meta";
import { useToast } from "../lib/toast";
import { addBusinessDays, dueLabel, formatDate, localDateInput, toIsoFromDateInput } from "../lib/format";
import type { Activity, Task } from "../types";

const OPEN_FILTER = JSON.stringify([{ field: "status", op: "eq", value: "open" }]);

function TaskCheck({
  task,
  checked,
  onComplete,
  manual,
}: {
  task: Task;
  checked: boolean;
  onComplete: (task: Task) => void;
  manual?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const toast = useToast();
  const done = checked || task.status === "completed";

  const complete = async () => {
    if (done || pending) return;
    if (manual) {
      onComplete(task);
      return;
    }
    setPending(true);
    setFailed(false);
    try {
      await api.patch(`/tasks/${task.id}/complete`, { completed: true });
      onComplete(task);
      toast.success("Task completed.");
    } catch (err) {
      setFailed(true);
      toast.error(err instanceof Error ? err.message : "Could not complete that task.");
    } finally {
      setPending(false);
    }
  };

  return (
    <button
      type="button"
      className={`task-check ${done ? "checked" : ""}`}
      aria-label={done ? `Completed: ${task.title}` : `Complete ${task.title}`}
      aria-pressed={done}
      title={done ? "Completed" : "Mark complete"}
      onClick={(event) => {
        event.stopPropagation();
        void complete();
      }}
      disabled={pending}
      style={failed ? { borderColor: "var(--danger)" } : undefined}
    >
      <CheckCircle2 size={13} strokeWidth={2.25} />
    </button>
  );
}

function FollowUpModal({
  task,
  open,
  onClose,
  onCreated,
}: {
  task: Task | null;
  open: boolean;
  onClose: () => void;
  onCreated: (task: Task) => void;
}) {
  const { meta } = useMeta();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState(addBusinessDays(3));
  const [assigneeId, setAssigneeId] = useState("");

  useEffect(() => {
    if (!open || !task) return;
    setTitle(`Follow up: ${task.title}`.slice(0, 200));
    setDueDate(addBusinessDays(3));
    setAssigneeId(task.assigneeId ?? meta.users[0]?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task?.id]);

  const submit = async () => {
    if (!task || !title.trim()) return;
    setSaving(true);
    try {
      await api.post("/tasks", {
        title,
        dueDate: toIsoFromDateInput(dueDate),
        dueTime: "09:00",
        type: task.type,
        priority: task.priority,
        assigneeId: assigneeId || meta.users[0]?.id,
        contactId: task.contactId,
        companyId: task.companyId,
        queueId: task.queueId,
        notes: `Follow-up to: ${task.title}`,
      });
      toast.success("Follow-up task created.");
      onCreated(task);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the follow-up task.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Create a follow-up task"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void submit()}>
            Create follow-up
          </Button>
        </>
      }
    >
      <div className="form-stack">
        <Field label="Task title" required>
          <TextInput value={title} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label="Due date">
          <TextInput type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
        </Field>
        <Field label="Assigned to">
          <Select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
            {meta.users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </Select>
        </Field>
        {task?.contact ? (
          <div className="info-box">
            Linked to {task.contact.firstName} {task.contact.lastName}
            {task.company?.name ? ` · ${task.company.name}` : ""}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function TaskMode({
  tasks,
  onClose,
  onChanged,
  startId,
}: {
  tasks: Task[];
  onClose: () => void;
  onChanged: () => void;
  startId?: string | null;
}) {
  const toast = useToast();
  const [queue, setQueue] = useState<Task[]>(tasks);
  const [started, setStarted] = useState(false);
  const [index, setIndex] = useState(() => {
    if (!startId) return 0;
    const found = tasks.findIndex((task) => task.id === startId);
    return found >= 0 ? found : 0;
  });
  const [busy, setBusy] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [followUp, setFollowUp] = useState<Task | null>(null);
  const [followUpOpen, setFollowUpOpen] = useState(false);

  useEffect(() => {
    if (started) return;
    setQueue(tasks);
    setStarted(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks]);

  const current = queue[index] ?? null;
  const timeline = useApi<{ activities: Activity[] }>(
    current?.contactId ? `/activities?recordType=contact&recordId=${encodeURIComponent(current.contactId)}` : null,
  );

  useEffect(() => {
    setRescheduleDate(current ? localDateInput(current.dueDate) : "");
  }, [current?.id]);

  const goNext = () => {
    setFollowUp(null);
    if (index >= queue.length - 1) {
      onClose();
      return;
    }
    setIndex((value) => value + 1);
  };

  const complete = async () => {
    if (!current) return;
    setBusy(true);
    try {
      await api.patch(`/tasks/${current.id}/complete`, { completed: true });
      toast.success("Task completed.");
      setFollowUp(current);
      onChanged();
      setQueue((items) => items.filter((task) => task.id !== current.id));
      setIndex((value) => Math.min(value, Math.max(0, queue.length - 2)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not complete the task.");
    } finally {
      setBusy(false);
    }
  };

  const reschedule = async () => {
    if (!current || !rescheduleDate) return;
    setBusy(true);
    try {
      await api.patch(`/tasks/${current.id}`, { dueDate: toIsoFromDateInput(rescheduleDate) });
      toast.success(`Rescheduled for ${formatDate(toIsoFromDateInput(rescheduleDate))}.`);
      onChanged();
      setQueue((items) => items.filter((task) => task.id !== current.id));
      setIndex((value) => Math.min(value, Math.max(0, queue.length - 2)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reschedule the task.");
    } finally {
      setBusy(false);
    }
  };

  const due = current ? dueLabel(current.dueDate) : null;

  return (
    <div className="page">
      <div className="task-mode">
        <div className="row-between wrap" style={{ marginBottom: 14 }}>
          <div>
            <div className="inline" style={{ gap: 8 }}>
              <h1 className="page-title">
                <ListChecks size={22} strokeWidth={1.75} /> Task mode
              </h1>
              <Badge tone="info">
                {queue.length ? `Task ${Math.min(index + 1, queue.length)} of ${queue.length}` : "No open tasks"}
              </Badge>
            </div>
            <p className="page-subtitle">One task at a time. Completion and rescheduling save immediately.</p>
          </div>
          <Button variant="outline" icon={<X size={15} />} onClick={onClose}>
            Close task mode
          </Button>
        </div>

        {followUp ? (
          <div className="success-box row-between wrap" style={{ marginBottom: 14 }}>
            <span>
              Completed “{followUp.title}”. Create a follow-up task due {formatDate(addBusinessDays(3))}?
            </span>
            <span className="inline" style={{ gap: 8 }}>
              <Button size="sm" variant="primary" onClick={() => setFollowUpOpen(true)}>
                Create follow-up
              </Button>
              <Button size="sm" variant="ghost" onClick={() => (queue.length ? setFollowUp(null) : onClose())}>
                Dismiss
              </Button>
            </span>
          </div>
        ) : null}

        {!current ? (
          <div className="task-mode-card">
            <div className="empty-state">
              <h3>Task mode complete</h3>
              <p>You have worked through every open task in this queue. Reload the page to pick up new work.</p>
              <Button variant="primary" onClick={onClose} style={{ marginTop: 12 }}>
                Back to tasks
              </Button>
            </div>
          </div>
        ) : (
          <div className="stack gap-16">
            <div className="task-mode-card">
              <div className="row-between" style={{ alignItems: "flex-start" }}>
                <div className="task-row" style={{ alignItems: "flex-start", flex: 1 }}>
                  <TaskCheck task={current} checked={false} manual onComplete={() => void complete()} />
                  <div>
                    <h2 className="task-title" style={{ fontSize: 21 }}>
                      {current.title}
                    </h2>
                    <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                      <Badge tone={priorityTone(current.priority)}>{current.priority} priority</Badge>
                      <Badge tone={due?.overdue ? "danger" : "neutral"}>{due?.text}</Badge>
                      <Badge tone="outline">{current.type}</Badge>
                      {current.queue ? <Badge tone="purple">{current.queue.name}</Badge> : null}
                    </div>
                  </div>
                </div>
              </div>

              <div className="detail-grid" style={{ marginTop: 20 }}>
                <div>
                  <div className="detail-item-label">Associated contact</div>
                  <div className="detail-item-value">
                    {current.contact ? (
                      <Link to={`/contacts/${current.contact.id}`}>
                        {current.contact.firstName} {current.contact.lastName}
                      </Link>
                    ) : (
                      "--"
                    )}
                  </div>
                </div>
                <div>
                  <div className="detail-item-label">Associated company</div>
                  <div className="detail-item-value">{current.company?.name ?? "--"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Assigned to</div>
                  <div className="detail-item-value">{current.assignee?.name ?? "Unassigned"}</div>
                </div>
                <div>
                  <div className="detail-item-label">Due</div>
                  <div className="detail-item-value">
                    {formatDate(current.dueDate)}
                    {current.dueTime ? ` at ${current.dueTime}` : ""}
                  </div>
                </div>
              </div>

              {current.notes ? (
                <div style={{ marginTop: 16 }}>
                  <div className="detail-item-label">Notes</div>
                  <div className="small" style={{ marginTop: 3, whiteSpace: "pre-wrap" }}>
                    {current.notes}
                  </div>
                </div>
              ) : null}

              <div className="inline wrap" style={{ gap: 8, marginTop: 22 }}>
                <Button variant="primary" icon={<CheckCircle2 size={15} />} loading={busy} onClick={() => void complete()}>
                  Complete and continue
                </Button>
                <Button variant="outline" icon={<SkipForward size={15} />} onClick={goNext} disabled={busy}>
                  Skip
                </Button>
                <Button variant="ghost" icon={<Clock size={15} />} onClick={() => setRescheduleDate(localDateInput(current.dueDate))}>
                  Reschedule
                </Button>
              </div>

              <div className="inline wrap" style={{ gap: 8, marginTop: 12 }}>
                <TextInput
                  type="date"
                  value={rescheduleDate}
                  onChange={(event) => setRescheduleDate(event.target.value)}
                  style={{ maxWidth: 180 }}
                  aria-label="Reschedule due date"
                />
                <Button variant="outline" loading={busy} onClick={() => void reschedule()}>
                  Save new date
                </Button>
                <Button
                  variant="ghost"
                  icon={<RotateCcw size={14} />}
                  onClick={() => setRescheduleDate(localDateInput(current.dueDate))}
                >
                  Reset
                </Button>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <span className="panel-title">Record timeline</span>
                {current.contact ? (
                  <Link to={`/contacts/${current.contact.id}`} className="btn-link small">
                    Open contact
                  </Link>
                ) : null}
              </div>
              {!current.contactId ? (
                <div className="card-body small muted">This task has no associated contact, so there is no record timeline.</div>
              ) : timeline.loading ? (
                <LoadingState label="Loading timeline" />
              ) : timeline.error ? (
                <ErrorState message={timeline.error} onRetry={timeline.reload} />
              ) : (
                <Timeline activities={timeline.data?.activities ?? []} onChanged={timeline.reload} />
              )}
            </div>
          </div>
        )}
      </div>

      <FollowUpModal
        task={followUp}
        open={followUpOpen}
        onClose={() => {
          setFollowUpOpen(false);
          setFollowUp(null);
        }}
        onCreated={() => onChanged()}
      />
    </div>
  );
}

export default function TasksPage() {
  useTitle("Tasks");
  const toast = useToast();
  const { meta } = useMeta();
  const [params, setParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [completedIds, setCompletedIds] = useState<Set<string>>(new Set());
  const [followUpTask, setFollowUpTask] = useState<Task | null>(null);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taskModeOpen, setTaskModeOpen] = useState(false);
  const [startTaskId, setStartTaskId] = useState<string | null>(null);

  const openTasks = useApi<{ rows: Task[] }>(
    `/tasks${qs({ pageSize: 100, filters: OPEN_FILTER, sort: "dueDate", dir: "asc" })}`,
    [reloadKey],
  );

  useEffect(() => {
    const next = new URLSearchParams(params);
    let changed = false;
    if (params.get("create") === "task") {
      setCreateOpen(true);
      next.delete("create");
      changed = true;
    }
    if (params.get("task")) {
      setStartTaskId(params.get("task"));
      setTaskModeOpen(true);
      next.delete("task");
      changed = true;
    }
    if (changed) setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.toString()]);

  const refresh = () => {
    setReloadKey((value) => value + 1);
    openTasks.reload();
  };

  const runBulk = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post("/tasks/bulk", { action, ids: bulkIds, payload });
      toast.success(action === "delete" ? "Tasks deleted." : "Tasks updated.");
      setAssignOpen(false);
      setDeleteOpen(false);
      setBulkIds([]);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That bulk action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleCompleted = (task: Task) => {
    setCompletedIds((current) => new Set(current).add(task.id));
    setFollowUpTask(task);
    refresh();
  };

  const columns: IndexColumn<Task>[] = useMemo(
    () => [
      {
        key: "title",
        label: "Task title",
        sortKey: "title",
        width: "30%",
        render: (row) => {
          const done = row.status === "completed" || completedIds.has(row.id);
          return (
            <div className="task-row">
              <TaskCheck task={row} checked={done} onComplete={handleCompleted} />
              <span className={`cell-strong task-title ${done ? "done" : ""}`}>{row.title}</span>
            </div>
          );
        },
      },
      {
        key: "status",
        label: "Status",
        sortKey: "status",
        render: (row) => (
          <Badge tone={row.status === "completed" || completedIds.has(row.id) ? "success" : "neutral"}>
            {row.status === "completed" || completedIds.has(row.id) ? "Completed" : "Open"}
          </Badge>
        ),
      },
      {
        key: "dueDate",
        label: "Due date",
        sortKey: "dueDate",
        render: (row) => {
          const due = dueLabel(row.dueDate);
          return <span className={`nowrap ${due.overdue && row.status !== "completed" ? "overdue" : "muted"}`}>{formatDate(row.dueDate)}</span>;
        },
      },
      { key: "type", label: "Task type", sortKey: "type", render: (row) => <Badge tone="outline">{row.type}</Badge> },
      {
        key: "priority",
        label: "Priority",
        sortKey: "priority",
        render: (row) => <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>,
      },
      {
        key: "assignee",
        label: "Assigned to",
        sortKey: "assignee",
        render: (row) => (
          <span className="owner-cell">
            <Avatar name={row.assignee?.name ?? "Unassigned"} size={22} />
            <span className="truncate">{row.assignee?.name ?? "--"}</span>
          </span>
        ),
      },
      {
        key: "queue",
        label: "Queue",
        sortKey: "queue",
        render: (row) => (row.queue ? <Badge tone="purple">{row.queue.name}</Badge> : <span className="muted">--</span>),
      },
      {
        key: "contact",
        label: "Associated contact",
        sortKey: "contact",
        render: (row) =>
          row.contact ? (
            <Link to={`/contacts/${row.contact.id}`} className="truncate-cell" onClick={(event) => event.stopPropagation()}>
              {row.contact.firstName} {row.contact.lastName}
            </Link>
          ) : (
            <span className="muted">--</span>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [completedIds],
  );

  const filters: IndexFilter[] = [
    { key: "assigneeId", label: "Assigned to", options: meta.users.map((user) => ({ value: user.id, label: user.name })) },
    {
      key: "status",
      label: "Status",
      options: [
        { value: "open", label: "Open" },
        { value: "completed", label: "Completed" },
      ],
    },
    { key: "type", label: "Task type", options: ["Call", "Email", "To-do"].map((type) => ({ value: type, label: type })) },
    { key: "priority", label: "Priority", options: meta.priorities.map((priority) => ({ value: priority, label: priority })) },
    { key: "queueId", label: "Queue", options: meta.queues.map((queue) => ({ value: queue.id, label: queue.name })) },
  ];

  const bulkActions: BulkAction<Task>[] = [
    {
      key: "complete",
      label: "Complete",
      onClick: (ids) => {
        setBulkIds(ids);
        void api
          .post("/tasks/bulk", { action: "complete", ids, payload: {} })
          .then(() => {
            toast.success("Tasks completed.");
            setCompletedIds((current) => new Set([...current, ...ids]));
            refresh();
          })
          .catch((err: unknown) => toast.error(err instanceof Error ? err.message : "Could not complete those tasks."));
      },
    },
    {
      key: "assign",
      label: "Assign",
      icon: <UserCog size={14} />,
      onClick: (ids) => {
        setBulkIds(ids);
        setAssignOpen(true);
      },
    },
    {
      key: "export",
      label: "Export",
      onClick: (ids) => {
        void api.download(`/tasks/export${qs({ ids: ids.join(",") })}`, "moonlight-tasks.csv");
      },
    },
    {
      key: "delete",
      label: "Delete",
      danger: true,
      icon: <Trash2 size={14} />,
      onClick: (ids) => {
        setBulkIds(ids);
        setDeleteOpen(true);
      },
    },
  ];

  return (
    <>
      {taskModeOpen ? (
        openTasks.loading && !openTasks.data ? (
          <div className="page">
            <LoadingState label="Preparing task mode" />
          </div>
        ) : openTasks.error ? (
          <div className="page">
            <ErrorState message={openTasks.error} onRetry={openTasks.reload} />
          </div>
        ) : (
          <TaskMode
            tasks={openTasks.data?.rows ?? []}
            startId={startTaskId}
            onClose={() => setTaskModeOpen(false)}
            onChanged={refresh}
          />
        )
      ) : (
        <>
          <div style={{ padding: "12px 24px 0", maxWidth: 1600, margin: "0 auto" }}>
            {followUpTask ? (
              <div className="success-box row-between wrap">
                <span>
                  Task completed. Create a follow-up task due {formatDate(addBusinessDays(3))} for{" "}
                  {followUpTask.contact
                    ? `${followUpTask.contact.firstName} ${followUpTask.contact.lastName}`
                    : "this record"}
                  ?
                </span>
                <span className="inline" style={{ gap: 8 }}>
                  <Button size="sm" variant="primary" onClick={() => setFollowUpOpen(true)}>
                    Create follow-up
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setFollowUpTask(null)}>
                    Not now
                  </Button>
                </span>
              </div>
            ) : null}
            <div className="inline" style={{ justifyContent: "flex-end", gap: 8, paddingBottom: 8 }}>
              <Button
                variant="outline"
                size="sm"
                icon={<ListChecks size={15} />}
                onClick={() => {
                  setStartTaskId(null);
                  setTaskModeOpen(true);
                }}
              >
                Task mode{openTasks.data ? ` (${openTasks.data.rows.length} open)` : ""}
              </Button>
            </div>
          </div>
          <ObjectIndex<Task>
            key={reloadKey}
            objectType="task"
            title="Tasks"
            totalLabel="tasks"
            titleIcon={<ListChecks size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} />}
            endpoint="/tasks"
            columns={columns}
            filters={filters}
            defaultSort="dueDate"
            defaultDir="asc"
            createLabel="Create task"
            onCreate={() => setCreateOpen(true)}
            onRowClick={() => undefined}
            onOpenRecord={(row) => `/tasks?task=${row.id}`}
            rowLabel={(row) => row.title}
            rowSubtitle={(row) => `${row.type} · ${row.priority} priority`}
            columnsStorageKey="tasks"
            bulkActions={bulkActions}
            emptyTitle="No tasks found"
            renderPreview={(row) => (
              <div className="stack gap-12">
                <div>
                  <div className="strong" style={{ fontSize: 16 }}>
                    {row.title}
                  </div>
                  <div className="small muted">
                    {row.type} · {row.priority} priority
                  </div>
                </div>
                <div className="detail-grid">
                  <div>
                    <div className="detail-item-label">Status</div>
                    <div className="detail-item-value">{row.status === "completed" ? "Completed" : "Open"}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Due date</div>
                    <div className="detail-item-value">{formatDate(row.dueDate)}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Assigned to</div>
                    <div className="detail-item-value">{row.assignee?.name ?? "--"}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Queue</div>
                    <div className="detail-item-value">{row.queue?.name ?? "--"}</div>
                  </div>
                  <div>
                    <div className="detail-item-label">Contact</div>
                    <div className="detail-item-value">
                      {row.contact ? (
                        <Link to={`/contacts/${row.contact.id}`}>
                          {row.contact.firstName} {row.contact.lastName}
                        </Link>
                      ) : (
                        "--"
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="detail-item-label">Company</div>
                    <div className="detail-item-value">{row.company?.name ?? "--"}</div>
                  </div>
                </div>
                {row.notes ? (
                  <div className="small" style={{ whiteSpace: "pre-wrap" }}>
                    {row.notes}
                  </div>
                ) : null}
              </div>
            )}
            renderMobileCard={(row) => (
              <div>
                <div className="mobile-card-top">
                  <div className="task-row">
                    <TaskCheck
                      task={row}
                      checked={row.status === "completed" || completedIds.has(row.id)}
                      onComplete={handleCompleted}
                    />
                    <div>
                      <div className={`mobile-card-name task-title ${row.status === "completed" ? "done" : ""}`}>{row.title}</div>
                      <div className="mobile-card-sub">
                        {row.contact ? `${row.contact.firstName} ${row.contact.lastName}` : "No contact"}
                      </div>
                    </div>
                  </div>
                  <Badge tone={priorityTone(row.priority)}>{row.priority}</Badge>
                </div>
                <div className="inline wrap" style={{ gap: 6, marginTop: 8 }}>
                  <Badge tone="neutral">{formatDate(row.dueDate)}</Badge>
                  <Badge tone="outline">{row.type}</Badge>
                  <span className="tiny muted">{row.assignee?.name ?? "Unassigned"}</span>
                </div>
              </div>
            )}
          />
        </>
      )}

      <Drawer open={createOpen} title="Create task" subtitle="Track a follow-up for your team" onClose={() => setCreateOpen(false)} wide>
        <TaskForm
          onCancel={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            refresh();
          }}
        />
      </Drawer>

      <FollowUpModal
        task={followUpTask}
        open={followUpOpen}
        onClose={() => {
          setFollowUpOpen(false);
          setFollowUpTask(null);
        }}
        onCreated={() => refresh()}
      />

      <AssignDialog
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        saving={busy}
        onAssign={(assigneeId) => void runBulk("assign", { assigneeId })}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete ${bulkIds.length} task${bulkIds.length === 1 ? "" : "s"}?`}
        message="Deleted tasks disappear from lists and task mode. This cannot be undone."
        confirmLabel="Delete tasks"
        loading={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void runBulk("delete", {})}
      />
    </>
  );
}
