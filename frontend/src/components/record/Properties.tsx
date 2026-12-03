import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, Pencil, X } from "lucide-react";
import { Select } from "../ui";

export type PropertyField = {
  key: string;
  label: string;
  value: string | number | boolean | null | undefined;
  type?: "text" | "email" | "phone" | "number" | "select" | "date" | "boolean" | "url";
  options?: { value: string; label: string }[];
  editable?: boolean;
  onSave?: (key: string, value: string | boolean | number | null) => Promise<void>;
  display?: ReactNode;
  placeholder?: string;
};

export function PropertyList({
  fields,
  title = "About this record",
  children,
}: {
  fields: PropertyField[];
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div className="about-section">
      <div className="about-heading">
        <span>{title}</span>
      </div>
      {fields.map((field) => (
        <PropertyRow key={field.key} field={field} />
      ))}
      {children}
    </div>
  );
}

export function PropertyRow({ field }: { field: PropertyField }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(field.value ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(String(field.value ?? ""));
  }, [field.value]);

  const display =
    field.display !== undefined
      ? field.display
      : field.value === null || field.value === undefined || field.value === ""
        ? "--"
        : field.type === "boolean"
          ? field.value
            ? "Yes"
            : "No"
          : field.type === "date"
            ? String(field.value).slice(0, 10)
            : String(field.value);

  const save = async (value: string | boolean | number | null) => {
    if (!field.onSave) return;
    setSaving(true);
    setError(null);
    try {
      await field.onSave(field.key, value);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this property.");
    } finally {
      setSaving(false);
    }
  };

  if (editing && field.editable) {
    return (
      <div className="prop">
        <div className="prop-label">{field.label}</div>
        <div className="stack gap-4">
          <div className="prop-editor">
            {field.type === "select" ? (
              <Select value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus>
                <option value="">--</option>
                {(field.options ?? []).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            ) : field.type === "boolean" ? (
              <Select value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            ) : (
              <input
                className="input"
                type={field.type === "number" ? "number" : field.type === "email" ? "email" : field.type === "date" ? "date" : "text"}
                value={draft}
                autoFocus
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void save(field.type === "boolean" ? draft === "true" : field.type === "number" ? (draft === "" ? null : Number(draft)) : draft);
                  }
                  if (event.key === "Escape") setEditing(false);
                }}
              />
            )}
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              aria-label="Save property"
              disabled={saving}
              onClick={() =>
                void save(field.type === "boolean" ? draft === "true" : field.type === "number" ? (draft === "" ? null : Number(draft)) : draft)
              }
            >
              <Check size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              aria-label="Cancel editing"
              onClick={() => {
                setEditing(false);
                setDraft(String(field.value ?? ""));
              }}
            >
              <X size={15} />
            </button>
          </div>
          {error ? <span className="field-error">{error}</span> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="prop">
      <div className="prop-label">{field.label}</div>
      <div
        className={`prop-value ${display === "--" ? "prop-empty" : ""}`}
        onClick={() => field.editable && setEditing(true)}
        role={field.editable ? "button" : undefined}
        tabIndex={field.editable ? 0 : undefined}
        onKeyDown={(event) => {
          if (field.editable && (event.key === "Enter" || event.key === " ")) setEditing(true);
        }}
        title={field.editable ? "Click to edit" : undefined}
        style={field.editable ? { cursor: "pointer" } : undefined}
      >
        {field.type === "email" && field.value ? (
          <a href={`mailto:${field.value}`} onClick={(event) => event.stopPropagation()}>
            {field.value}
          </a>
        ) : field.type === "phone" && field.value ? (
          <a href={`tel:${String(field.value).replace(/[^\d+]/g, "")}`} onClick={(event) => event.stopPropagation()}>
            {field.value}
          </a>
        ) : field.type === "url" && field.value ? (
          <a href={`https://${String(field.value)}`} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
            {field.value}
          </a>
        ) : (
          <span className="inline" style={{ gap: 4 }}>
            {display}
            {field.editable ? <Pencil size={11} style={{ opacity: 0.35 }} /> : null}
          </span>
        )}
      </div>
    </div>
  );
}

export function CollapsibleAbout({
  title,
  children,
  defaultOpen = true,
  count,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  count?: number;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="about-section">
      <button
        type="button"
        className="about-heading"
        onClick={() => setOpen((value) => !value)}
        style={{ border: 0, background: "none", padding: 0, width: "100%", display: "flex", justifyContent: "space-between" }}
      >
        <span>
          {title}
          {count !== undefined ? <span className="count-pill" style={{ marginLeft: 6 }}>{count}</span> : null}
        </span>
        <ChevronDown size={15} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform 120ms" }} />
      </button>
      {open ? <div style={{ paddingTop: 6 }}>{children}</div> : null}
    </div>
  );
}
