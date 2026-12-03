import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, Mail, Pencil, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Modal,
  Select,
  TextArea,
  TextInput,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useApi, useTitle } from "../../lib/hooks";
import { useToast } from "../../lib/toast";
import { TOKENS, applyTokens } from "../../lib/richText";
import type { EmailTemplate } from "../../types";

const SAMPLE_VALUES = {
  firstName: "Avery",
  lastName: "Ramirez",
  city: "Sacramento",
  company: "Brightwave Solar",
  amount: 48200,
  closeDate: "Nov 30, 2026",
};

const CATEGORY_OPTIONS = ["Sales follow-up", "Outbound", "Operations", "Customer success", "Nurture", "General"];

function Highlighted({ text }: { text: string }) {
  const parts = text.split(/(\{\{[^}]+\}\})/g);
  return (
    <>
      {parts.map((part, index) => {
        if (!part.startsWith("{{")) return <span key={index}>{part}</span>;
        const known = TOKENS.some((token) => token.token === part);
        return (
          <span key={index} className={`token ${known ? "" : "missing"}`}>
            {part}
          </span>
        );
      })}
    </>
  );
}

export function TemplateDetail({
  template,
  onChanged,
  onDeleted,
  hideOpen,
}: {
  template: EmailTemplate;
  onChanged: () => void;
  onDeleted?: () => void;
  hideOpen?: boolean;
}) {
  const toast = useToast();
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: template.name,
    category: template.category,
    subject: template.subject,
    body: template.body,
  });

  useEffect(() => {
    setForm({ name: template.name, category: template.category, subject: template.subject, body: template.body });
    setEditing(false);
  }, [template.id, template.name, template.category, template.subject, template.body]);

  const insertToken = (token: string) => {
    const element = bodyRef.current;
    if (!element) {
      setForm((current) => ({ ...current, body: `${current.body}${token}` }));
      return;
    }
    const start = element.selectionStart ?? form.body.length;
    const end = element.selectionEnd ?? start;
    const next = `${form.body.slice(0, start)}${token}${form.body.slice(end)}`;
    setForm((current) => ({ ...current, body: next }));
    window.requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const save = async () => {
    setSaving(true);
    try {
      await api.patch(`/templates/${template.id}`, form);
      toast.success("Template saved.");
      setEditing(false);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the template.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await api.del(`/templates/${template.id}`);
      toast.success("Template deleted.");
      setDeleteOpen(false);
      if (onDeleted) onDeleted();
      else onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the template.");
    } finally {
      setSaving(false);
    }
  };

  const sourceSubject = editing ? form.subject : template.subject;
  const sourceBody = editing ? form.body : template.body;
  const previewSubject = applyTokens(sourceSubject, SAMPLE_VALUES);
  const previewBody = applyTokens(sourceBody, SAMPLE_VALUES);
  const placeholderMatches = [
    ...sourceSubject.matchAll(/\{\{[^}]+\}\}/g),
    ...sourceBody.matchAll(/\{\{[^}]+\}\}/g),
  ].map((match) => match[0]);
  const unsupported = [...new Set(placeholderMatches)].filter(
    (token) => !TOKENS.some((known) => known.token === token),
  );

  return (
    <>
      <div className="card card-pad">
        <div className="row-between" style={{ alignItems: "flex-start", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div className="inline wrap" style={{ gap: 6 }}>
              <Badge tone="info">{editing ? form.category : template.category}</Badge>
              {template.isSeed ? <Badge tone="outline">Seed template</Badge> : null}
            </div>
            <h2 style={{ fontSize: 19, marginTop: 6 }}>{editing ? form.name : template.name}</h2>
            <div className="tiny muted">For logged emails only — no message is ever delivered from Moonlight CRM.</div>
          </div>
          <div className="inline" style={{ gap: 6, flexShrink: 0 }}>
            {hideOpen ? null : (
              <Link to={`/templates/${template.id}`} className="btn btn-outline btn-sm" title="Open full page">
                <ExternalLink size={14} strokeWidth={1.75} /> Open
              </Link>
            )}
            {editing ? null : (
              <Button size="sm" variant="outline" icon={<Pencil size={14} strokeWidth={1.75} />} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={<Trash2 size={14} strokeWidth={1.75} />} onClick={() => setDeleteOpen(true)}>
              Delete
            </Button>
          </div>
        </div>

        {editing ? (
          <div className="form-stack" style={{ marginTop: 16 }}>
            <div className="form-grid">
              <Field label="Template name">
                <TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </Field>
              <Field label="Category">
                <Select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                  {CATEGORY_OPTIONS.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Subject">
              <TextInput value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })} />
            </Field>
            <Field label="Email body">
              <textarea
                className="textarea"
                ref={bodyRef}
                value={form.body}
                onChange={(event) => setForm({ ...form, body: event.target.value })}
                style={{ minHeight: 200, fontFamily: "inherit" }}
              />
            </Field>
            <div className="template-token-bar">
              {TOKENS.map((token) => (
                <button key={token.token} type="button" className="chip" onClick={() => insertToken(token.token)}>
                  {token.label}
                </button>
              ))}
            </div>
            <div className="inline" style={{ justifyContent: "flex-end", gap: 8 }}>
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  setForm({ name: template.name, category: template.category, subject: template.subject, body: template.body });
                }}
              >
                Cancel
              </Button>
              <Button variant="primary" loading={saving} onClick={() => void save()}>
                Save template
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div style={{ marginTop: 16 }}>
              <div className="preview-label">Subject</div>
              <div className="strong">
                <Highlighted text={template.subject} />
              </div>
            </div>
            <div style={{ marginTop: 14 }}>
              <div className="preview-label">Template body</div>
              <div style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.6 }}>
                <Highlighted text={template.body} />
              </div>
            </div>
            <div style={{ marginTop: 18 }}>
              <div className="preview-label">Preview with sample values</div>
              {unsupported.length ? (
                <div className="warning-box" style={{ marginBottom: 8 }}>
                  Unsupported placeholders stay visible:{" "}
                  {unsupported.map((token) => (
                    <span key={token} className="token missing">
                      {token}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="template-preview">
                <div className="strong" style={{ marginBottom: 12 }}>
                  {previewSubject}
                </div>
                {previewBody}
              </div>
            </div>
          </>
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete template?"
        message={`“${template.name}” will be removed from the shared template library. Emails that already used it keep their logged content.`}
        confirmLabel="Delete template"
        loading={saving}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void remove()}
      />
    </>
  );
}

export default function TemplatesPage() {
  useTitle("Templates");
  const toast = useToast();
  const { data, loading, error, reload } = useApi<{ templates: EmailTemplate[] }>("/templates");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: "",
    category: "Sales follow-up",
    subject: "",
    body: "",
  });

  const templates = data?.templates ?? [];
  const selected = templates.find((template) => template.id === selectedId) ?? templates[0] ?? null;

  useEffect(() => {
    if (!selectedId && templates.length) setSelectedId(templates[0].id);
  }, [templates, selectedId]);

  const grouped = useMemo(() => {
    const map = new Map<string, EmailTemplate[]>();
    for (const template of templates) {
      const list = map.get(template.category) ?? [];
      list.push(template);
      map.set(template.category, list);
    }
    return [...map.entries()];
  }, [templates]);

  const createTemplate = async () => {
    setSaving(true);
    try {
      const result = await api.post<{ template: EmailTemplate }>("/templates", form);
      toast.success("Template created.");
      setCreateOpen(false);
      setForm({ name: "", category: "Sales follow-up", subject: "", body: "" });
      reload();
      setSelectedId(result.template.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the template.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Mail size={22} strokeWidth={1.75} style={{ color: "var(--muted)" }} /> Templates
          </h1>
          <div className="page-subtitle">Reusable email copy for logged outreach. Templates never send email.</div>
        </div>
        <div className="page-actions">
          <Button variant="primary" icon={<Plus size={16} strokeWidth={2} />} onClick={() => setCreateOpen(true)}>
            Create template
          </Button>
        </div>
      </div>

      {loading && !data ? (
        <LoadingState label="Loading templates" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : templates.length === 0 ? (
        <EmptyState
          title="No templates yet"
          message="Create a template to speed up logged emails."
          action={
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              Create template
            </Button>
          }
        />
      ) : (
        <div className="template-layout">
          <div className="template-list">
            {grouped.map(([category, items]) => (
              <div key={category}>
                <div className="flyout-heading" style={{ color: "var(--muted)", padding: "10px 14px 4px" }}>
                  {category}
                </div>
                {items.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className={`template-item ${selected?.id === template.id ? "active" : ""}`}
                    onClick={() => setSelectedId(template.id)}
                    style={{ width: "100%", border: 0, textAlign: "left", background: selected?.id === template.id ? "#eef4f9" : "transparent", cursor: "pointer" }}
                  >
                    <div style={{ fontWeight: 500, color: "var(--heading)" }}>{template.name}</div>
                    <div className="tiny muted truncate">{template.subject}</div>
                  </button>
                ))}
              </div>
            ))}
          </div>

          <div>
            {selected ? (
              <TemplateDetail
                template={selected}
                onChanged={reload}
                onDeleted={() => {
                  reload();
                  setSelectedId(null);
                }}
              />
            ) : (
              <div className="card card-pad empty-state">Select a template to preview it.</div>
            )}
          </div>
        </div>
      )}

      <Modal
        open={createOpen}
        title="Create template"
        onClose={() => setCreateOpen(false)}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void createTemplate()}>
              Create template
            </Button>
          </>
        }
      >
        <div className="form-stack">
          <div className="form-grid">
            <Field label="Template name" required>
              <TextInput value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} autoFocus />
            </Field>
            <Field label="Category">
              <Select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                {CATEGORY_OPTIONS.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Subject" required>
            <TextInput value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })} />
          </Field>
          <Field label="Email body" required hint="Use {{contact.first_name}}, {{contact.city}} or {{company.name}} to personalize.">
            <TextArea value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} style={{ minHeight: 180 }} />
          </Field>
          <div className="template-token-bar">
            {TOKENS.map((token) => (
              <button
                key={token.token}
                type="button"
                className="chip"
                onClick={() => setForm((current) => ({ ...current, body: `${current.body}${token.token}` }))}
              >
                {token.label}
              </button>
            ))}
          </div>
          <div className="info-box">Templates are used only for emails logged to the timeline. Nothing is sent externally.</div>
        </div>
      </Modal>
    </div>
  );
}
