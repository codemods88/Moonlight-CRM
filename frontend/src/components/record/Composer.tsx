import { useRef, useState } from "react";
import {
  Bold,
  CalendarDays,
  CheckSquare,
  Italic,
  List,
  Mail,
  Maximize2,
  Minimize2,
  Phone,
  StickyNote,
  X,
} from "lucide-react";
import { api } from "../../lib/api";
import { useMeta } from "../../lib/meta";
import { useApi } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { localDateInput } from "../../lib/format";
import { TOKENS, applyTokens, sanitizeHtml } from "../../lib/richText";
import type { Contact, EmailTemplate } from "../../types";
import { Button, Field, IconButton, Select, TextArea, TextInput } from "../ui";

export type ComposerKind = "note" | "email" | "call" | "task" | "meeting";
type RecordType = "contact" | "company" | "deal" | "ticket";

const TITLES: Record<ComposerKind, string> = {
  note: "Log a note",
  email: "Log an email",
  call: "Log a call",
  task: "Create a task",
  meeting: "Log a meeting",
};

const ICONS: Record<ComposerKind, React.ReactNode> = {
  note: <StickyNote size={16} strokeWidth={1.75} />,
  email: <Mail size={16} strokeWidth={1.75} />,
  call: <Phone size={16} strokeWidth={1.75} />,
  task: <CheckSquare size={16} strokeWidth={1.75} />,
  meeting: <CalendarDays size={16} strokeWidth={1.75} />,
};

const defaultTime = () => {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
};

function combine(date: string, time: string): string {
  const parsed = new Date(`${date}T${time || "09:00"}:00`);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function ActivityComposer({
  kind,
  recordType,
  recordId,
  recordName,
  contact,
  tokenValues,
  onClose,
  onSaved,
}: {
  kind: ComposerKind;
  recordType: RecordType;
  recordId: string;
  recordName: string;
  contact?: Contact | null;
  tokenValues?: { company?: string; amount?: number; closeDate?: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const { meta } = useMeta();
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [followUpDate, setFollowUpDate] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() + 3);
    return localDateInput(date);
  });

  const [email, setEmail] = useState({
    to: contact?.email ?? "",
    cc: "",
    bcc: "",
    subject: "",
    body: "",
  });

  const [call, setCall] = useState({
    outcome: "Connected",
    direction: "outbound",
    date: localDateInput(new Date()),
    time: defaultTime(),
    duration: "15",
    notes: "",
  });

  const [task, setTask] = useState({
    title: "",
    dueDate: localDateInput(new Date()),
    dueTime: "09:00",
    type: "To-do",
    priority: "Medium",
    queueId: "",
    assigneeId: meta.users[0]?.id ?? "",
    notes: "",
  });

  const [meeting, setMeeting] = useState({
    title: "",
    attendees: contact ? `${contact.firstName} ${contact.lastName}` : "",
    date: localDateInput(new Date()),
    time: defaultTime(),
    duration: "30",
    location: "",
    description: "",
    outcome: "Scheduled",
  });

  const templates = useApi<{ templates: EmailTemplate[] }>(kind === "email" ? "/templates" : null);

  const tokens = {
    firstName: contact?.firstName,
    lastName: contact?.lastName,
    city: contact?.city,
    company: tokenValues?.company,
    amount: tokenValues?.amount,
    closeDate: tokenValues?.closeDate,
  };

  const insertIntoEditor = (text: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand("insertText", false, text);
    setNote(editorRef.current.innerHTML);
  };

  const applyTemplate = (templateId: string) => {
    const template = templates.data?.templates.find((item) => item.id === templateId);
    if (!template) return;
    setEmail((current) => ({
      ...current,
      subject: applyTokens(template.subject, tokens),
      body: applyTokens(template.body, tokens),
    }));
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      let payload: Record<string, unknown>;
      if (kind === "note") {
        const html = sanitizeHtml(editorRef.current?.innerHTML ?? note);
        if (!html || html === "<br>" || !(editorRef.current?.innerText ?? "").trim()) {
          throw new Error("Write a note before saving.");
        }
        payload = { type: "note", title: (editorRef.current?.innerText ?? "Note").slice(0, 80), body: html };
        if (followUp) {
          payload.followUpTask = { dueDate: combine(followUpDate, "09:00") };
        }
      } else if (kind === "email") {
        if (!email.to.trim()) throw new Error("Add at least one recipient.");
        if (!email.subject.trim()) throw new Error("Add a subject line.");
        if (!email.body.trim()) throw new Error("Write the email body.");
        payload = {
          type: "email",
          title: email.subject,
          subject: email.subject,
          body: email.body,
          to: email.to,
          cc: email.cc,
          bcc: email.bcc,
        };
      } else if (kind === "call") {
        payload = {
          type: "call",
          title: `Call — ${call.outcome}`,
          body: call.notes,
          outcome: call.outcome,
          direction: call.direction,
          duration: Number(call.duration) || 0,
          occurredAt: combine(call.date, call.time),
        };
      } else if (kind === "task") {
        if (!task.title.trim()) throw new Error("Give the task a title.");
        payload = {
          type: "task",
          title: task.title,
          body: task.notes,
          task: {
            dueDate: combine(task.dueDate, task.dueTime),
            dueTime: task.dueTime,
            type: task.type,
            priority: task.priority,
            queueId: task.queueId || undefined,
            assigneeId: task.assigneeId,
          },
        };
      } else {
        if (!meeting.title.trim()) throw new Error("Give the meeting a title.");
        payload = {
          type: "meeting",
          title: meeting.title,
          body: meeting.description,
          occurredAt: combine(meeting.date, meeting.time),
          duration: Number(meeting.duration) || 0,
          outcome: meeting.outcome,
          attendees: meeting.attendees,
          location: meeting.location,
        };
      }

      await api.post("/activities", { ...payload, recordType, recordId });
      toast.success(kind === "email" ? "Email logged to the timeline. Nothing was sent." : "Saved to the timeline.");
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this activity.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`composer ${expanded ? "expanded" : ""}`} role="dialog" aria-label={TITLES[kind]}>
      <div className="composer-header">
        {ICONS[kind]}
        <span className="composer-title">{TITLES[kind]}</span>
        <span className="tiny" style={{ color: "rgba(255,255,255,0.82)" }}>
          {recordName}
        </span>
        <div className="composer-toggle inline" style={{ gap: 2 }}>
          <IconButton label={expanded ? "Restore composer" : "Expand composer"} onClick={() => setExpanded((value) => !value)}>
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </IconButton>
          <IconButton label="Close composer" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
      </div>

      <div className="composer-body">
        {kind === "note" ? (
          <>
            <div>
              <div className="rich-toolbar">
                <button type="button" aria-label="Bold" onMouseDown={(event) => event.preventDefault()} onClick={() => document.execCommand("bold")}>
                  <Bold size={14} />
                </button>
                <button type="button" aria-label="Italic" onMouseDown={(event) => event.preventDefault()} onClick={() => document.execCommand("italic")}>
                  <Italic size={14} />
                </button>
                <button
                  type="button"
                  aria-label="Bulleted list"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => document.execCommand("insertUnorderedList")}
                >
                  <List size={14} />
                </button>
                {TOKENS.slice(0, 4).map((token) => (
                  <button
                    key={token.token}
                    type="button"
                    className="tiny"
                    style={{ width: "auto", padding: "0 6px" }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertIntoEditor(token.token)}
                    title={`Insert ${token.label}`}
                  >
                    {token.label}
                  </button>
                ))}
              </div>
              <div
                ref={editorRef}
                className="rich-editor"
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-label="Note body"
                data-placeholder="Write a note about this record…"
                onInput={(event) => setNote((event.target as HTMLDivElement).innerHTML)}
                onPaste={(event) => {
                  const html = event.clipboardData.getData("text/html");
                  const text = event.clipboardData.getData("text/plain");
                  if (!html && !text) return;
                  event.preventDefault();
                  // Pasting untrusted HTML into a live contenteditable can fire
                  // handlers before the save-time sanitizer runs.
                  if (html) document.execCommand("insertHTML", false, sanitizeHtml(html));
                  else document.execCommand("insertText", false, text);
                }}
              />
            </div>
            <label className="inline" style={{ gap: 8, cursor: "pointer" }}>
              <input type="checkbox" className="checkbox" checked={followUp} onChange={(event) => setFollowUp(event.target.checked)} />
              Create a follow-up task in three business days
            </label>
            {followUp ? (
              <Field label="Follow-up due date">
                <TextInput type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} />
              </Field>
            ) : null}
          </>
        ) : null}

        {kind === "email" ? (
          <>
            <div className="info-box">Emails are recorded in the workspace outbox and timeline; nothing is delivered.</div>
            <div className="form-grid">
              <Field label="To" required>
                <TextInput value={email.to} onChange={(event) => setEmail({ ...email, to: event.target.value })} placeholder="name@example" />
              </Field>
              <Field label="Template">
                <Select defaultValue="" onChange={(event) => applyTemplate(event.target.value)}>
                  <option value="">Choose a template</option>
                  {(templates.data?.templates ?? []).map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Cc">
                <TextInput value={email.cc} onChange={(event) => setEmail({ ...email, cc: event.target.value })} />
              </Field>
              <Field label="Bcc">
                <TextInput value={email.bcc} onChange={(event) => setEmail({ ...email, bcc: event.target.value })} />
              </Field>
            </div>
            <Field label="Subject" required>
              <TextInput value={email.subject} onChange={(event) => setEmail({ ...email, subject: event.target.value })} />
            </Field>
            <Field label="Body" required>
              <TextArea value={email.body} onChange={(event) => setEmail({ ...email, body: event.target.value })} style={{ minHeight: 130 }} />
            </Field>
            <div className="token-hint">
              {TOKENS.map((token) => (
                <button
                  key={token.token}
                  type="button"
                  className="chip"
                  onClick={() => setEmail((current) => ({ ...current, body: `${current.body}${token.token}` }))}
                >
                  {token.label}
                </button>
              ))}
            </div>
          </>
        ) : null}

        {kind === "call" ? (
          <>
            {contact?.phone ? (
              <div className="inline-box small">
                <a href={`tel:${contact.phone.replace(/[^\d+]/g, "")}`} className="inline" style={{ gap: 6 }}>
                  <Phone size={14} /> {contact.phone}
                </a>
                <span className="muted"> · Calls are logged manually; nothing is dialled from this page.</span>
              </div>
            ) : (
              <div className="warning-box">This record has no phone number. You can still log the call manually.</div>
            )}
            <div className="form-grid">
              <Field label="Call outcome">
                <Select value={call.outcome} onChange={(event) => setCall({ ...call, outcome: event.target.value })}>
                  {["Connected", "Left voicemail", "No answer", "Bad timing", "Callback scheduled"].map((outcome) => (
                    <option key={outcome} value={outcome}>
                      {outcome}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Direction">
                <Select value={call.direction} onChange={(event) => setCall({ ...call, direction: event.target.value })}>
                  <option value="outbound">Outbound</option>
                  <option value="inbound">Inbound</option>
                </Select>
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Date">
                <TextInput type="date" value={call.date} onChange={(event) => setCall({ ...call, date: event.target.value })} />
              </Field>
              <Field label="Time">
                <TextInput type="time" value={call.time} onChange={(event) => setCall({ ...call, time: event.target.value })} />
              </Field>
            </div>
            <Field label="Duration (minutes)">
              <TextInput type="number" min={0} value={call.duration} onChange={(event) => setCall({ ...call, duration: event.target.value })} />
            </Field>
            <Field label="Notes">
              <TextArea value={call.notes} onChange={(event) => setCall({ ...call, notes: event.target.value })} style={{ minHeight: 120 }} />
            </Field>
          </>
        ) : null}

        {kind === "task" ? (
          <>
            <Field label="Task title" required>
              <TextInput value={task.title} onChange={(event) => setTask({ ...task, title: event.target.value })} autoFocus />
            </Field>
            <div className="form-grid">
              <Field label="Due date">
                <TextInput type="date" value={task.dueDate} onChange={(event) => setTask({ ...task, dueDate: event.target.value })} />
              </Field>
              <Field label="Time">
                <TextInput type="time" value={task.dueTime} onChange={(event) => setTask({ ...task, dueTime: event.target.value })} />
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Task type">
                <Select value={task.type} onChange={(event) => setTask({ ...task, type: event.target.value })}>
                  {["Call", "Email", "To-do"].map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Priority">
                <Select value={task.priority} onChange={(event) => setTask({ ...task, priority: event.target.value })}>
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
                <Select value={task.queueId} onChange={(event) => setTask({ ...task, queueId: event.target.value })}>
                  <option value="">No queue</option>
                  {meta.queues.map((queue) => (
                    <option key={queue.id} value={queue.id}>
                      {queue.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Assigned to">
                <Select value={task.assigneeId} onChange={(event) => setTask({ ...task, assigneeId: event.target.value })}>
                  {meta.users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Notes">
              <TextArea value={task.notes} onChange={(event) => setTask({ ...task, notes: event.target.value })} style={{ minHeight: 80 }} />
            </Field>
          </>
        ) : null}

        {kind === "meeting" ? (
          <>
            <Field label="Meeting title" required>
              <TextInput value={meeting.title} onChange={(event) => setMeeting({ ...meeting, title: event.target.value })} autoFocus />
            </Field>
            <Field label="Attendees">
              <TextInput value={meeting.attendees} onChange={(event) => setMeeting({ ...meeting, attendees: event.target.value })} />
            </Field>
            <div className="form-grid">
              <Field label="Date">
                <TextInput type="date" value={meeting.date} onChange={(event) => setMeeting({ ...meeting, date: event.target.value })} />
              </Field>
              <Field label="Start time">
                <TextInput type="time" value={meeting.time} onChange={(event) => setMeeting({ ...meeting, time: event.target.value })} />
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Duration (minutes)">
                <TextInput type="number" min={0} value={meeting.duration} onChange={(event) => setMeeting({ ...meeting, duration: event.target.value })} />
              </Field>
              <Field label="Outcome">
                <Select value={meeting.outcome} onChange={(event) => setMeeting({ ...meeting, outcome: event.target.value })}>
                  {["Scheduled", "Completed", "Rescheduled", "No-show"].map((outcome) => (
                    <option key={outcome} value={outcome}>
                      {outcome}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Location">
              <TextInput value={meeting.location} onChange={(event) => setMeeting({ ...meeting, location: event.target.value })} />
            </Field>
            <Field label="Description">
              <TextArea value={meeting.description} onChange={(event) => setMeeting({ ...meeting, description: event.target.value })} />
            </Field>
          </>
        ) : null}

        {error ? <div className="danger-box">{error}</div> : null}
      </div>

      <div className="composer-footer">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <span className="spacer" />
        {kind === "email" ? <span className="tiny muted">Logged only · never sent</span> : null}
        <Button variant="primary" loading={saving} onClick={() => void submit()}>
          {kind === "task" ? "Create task" : kind === "email" ? "Log email" : "Save"}
        </Button>
      </div>
    </div>
  );
}
