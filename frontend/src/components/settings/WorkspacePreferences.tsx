import { useEffect, useState } from "react";
import { ImagePlus, Palette, Save, Trash2 } from "lucide-react";
import { Button, Field, Select, TextInput } from "../ui";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import type { WorkspacePreferences } from "../../types";

type WorkspaceSettings = WorkspacePreferences & {
  id: string;
  name: string;
  slug: string;
  teamScoping: boolean;
};

const CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "CAD",
  "AUD",
  "INR",
  "JPY",
  "CNY",
  "SGD",
  "AED",
  "NZD",
  "CHF",
  "SEK",
  "ZAR",
  "BRL",
  "MXN",
];

const DATE_FORMATS = [
  { value: "MMM d, yyyy", label: "Mar 4, 2026" },
  { value: "MM/dd/yyyy", label: "03/04/2026" },
  { value: "dd/MM/yyyy", label: "04/03/2026" },
  { value: "yyyy-MM-dd", label: "2026-03-04" },
  { value: "d MMM yyyy", label: "4 Mar 2026" },
];

const FALLBACK_TIMEZONES = [
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Toronto",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Amsterdam",
  "Europe/Stockholm",
  "Europe/Warsaw",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Australia/Sydney",
  "Pacific/Auckland",
  "UTC",
];

const TIMEZONES = (() => {
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone");
    return supported?.length ? supported : FALLBACK_TIMEZONES;
  } catch {
    return FALLBACK_TIMEZONES;
  }
})();

const CURRENCY_NAMES = (() => {
  const names: Record<string, string> = {};
  for (const code of CURRENCIES) {
    try {
      names[code] = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: code,
        currencyDisplay: "name",
      }).format(0);
    } catch {
      names[code] = code;
    }
  }
  return names;
})();

const SEPARATOR_OPTIONS = [
  { value: ",", label: "Comma (,)" },
  { value: ".", label: "Period (.)" },
  { value: " ", label: "Space" },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function WorkspacePreferencesSection({
  workspace,
  isAdmin,
  isSuperAdmin,
  onSaved,
}: {
  workspace: WorkspaceSettings;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  onSaved: () => Promise<void> | void;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<WorkspacePreferences>(workspace);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft({
      currency: workspace.currency,
      timezone: workspace.timezone,
      dateFormat: workspace.dateFormat,
      timeFormat: workspace.timeFormat,
      weekStartsOn: workspace.weekStartsOn,
      currencyDecimals: workspace.currencyDecimals,
      thousandsSeparator: workspace.thousandsSeparator,
      decimalSeparator: workspace.decimalSeparator,
      currencyPosition: workspace.currencyPosition,
      fiscalYearStartMonth: workspace.fiscalYearStartMonth,
      brandColor: workspace.brandColor,
      logoDataUrl: workspace.logoDataUrl,
      notifyDealAssigned: workspace.notifyDealAssigned,
      notifyTaskDue: workspace.notifyTaskDue,
      notifyInbox: workspace.notifyInbox,
      mailboxSendMode: workspace.mailboxSendMode,
    });
  }, [workspace]);

  const update = <K extends keyof WorkspacePreferences>(key: K, value: WorkspacePreferences[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const uploadLogo = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Choose a PNG, JPEG, WebP or GIF image.");
      return;
    }
    if (file.size > 120 * 1024) {
      toast.error("Logo images must be 120 KB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") update("logoDataUrl", reader.result);
    };
    reader.onerror = () => toast.error("Could not read that image.");
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (!isAdmin) return;
    if (!isSuperAdmin && draft.currency !== workspace.currency) {
      toast.error("Only a Super Admin can change the workspace currency.");
      return;
    }
    if (draft.thousandsSeparator === draft.decimalSeparator) {
      toast.error("Thousands and decimal separators must be different.");
      return;
    }
    if (!/^#[0-9a-f]{6}$/i.test(draft.brandColor)) {
      toast.error("Enter a brand color as a six-digit hex value, for example #FF7A59.");
      return;
    }
    if (draft.currency !== workspace.currency) {
      const confirmed = window.confirm(
        `Change the workspace currency from ${workspace.currency} to ${draft.currency}?\n\nExisting deal amounts are not converted; only their display format changes.`,
      );
      if (!confirmed) return;
    }

    setSaving(true);
    try {
      // Currency is a Super Admin-only field. Send it only when allowed so an
      // Admin saving another preference is not rejected by the currency guard.
      const payload: Partial<WorkspacePreferences> = { ...draft };
      if (!isSuperAdmin) delete payload.currency;
      await api.patch<{ workspace: WorkspaceSettings }>("/settings/workspace", payload);
      toast.success("Workspace preferences saved.");
      await onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save workspace preferences.");
    } finally {
      setSaving(false);
    }
  };

  const timezoneOptions = TIMEZONES.includes(draft.timezone)
    ? TIMEZONES
    : [draft.timezone, ...TIMEZONES];

  return (
    <div className="stack gap-16">
      <div className="settings-card">
        <div className="row-between" style={{ marginBottom: 8 }}>
          <div>
            <h2 className="section-title">Workspace preferences</h2>
            <p className="small muted">
              These defaults apply to everyone in this workspace. Existing deal amounts are not converted when the
              currency changes.
            </p>
          </div>
          <Palette size={20} strokeWidth={1.75} style={{ color: "var(--orange)" }} />
        </div>

        <div className="form-grid" style={{ marginTop: 12 }}>
          <Field
            label="Currency"
            hint={
              isSuperAdmin
                ? "Super Admin only. Changing this changes the symbol and formatting, not stored amounts."
                : "Only a Super Admin can change the workspace currency."
            }
          >
            <Select
              value={draft.currency}
              disabled={!isSuperAdmin || !isAdmin}
              onChange={(event) => update("currency", event.target.value)}
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code} — {CURRENCY_NAMES[code]}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Timezone">
            <Select
              value={draft.timezone}
              disabled={!isAdmin}
              onChange={(event) => update("timezone", event.target.value)}
            >
              {timezoneOptions.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Date format">
            <Select
              value={draft.dateFormat}
              disabled={!isAdmin}
              onChange={(event) => update("dateFormat", event.target.value)}
            >
              {DATE_FORMATS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Time format">
            <Select
              value={draft.timeFormat}
              disabled={!isAdmin}
              onChange={(event) => update("timeFormat", event.target.value as "12h" | "24h")}
            >
              <option value="12h">12-hour (2:30 PM)</option>
              <option value="24h">24-hour (14:30)</option>
            </Select>
          </Field>

          <Field label="Week starts on">
            <Select
              value={String(draft.weekStartsOn)}
              disabled={!isAdmin}
              onChange={(event) => update("weekStartsOn", Number(event.target.value))}
            >
              <option value="0">Sunday</option>
              <option value="1">Monday</option>
            </Select>
          </Field>

          <Field label="Currency decimals">
            <Select
              value={String(draft.currencyDecimals)}
              disabled={!isAdmin}
              onChange={(event) => update("currencyDecimals", Number(event.target.value))}
            >
              {[0, 1, 2, 3].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Thousands separator">
            <Select
              value={draft.thousandsSeparator}
              disabled={!isAdmin}
              onChange={(event) => update("thousandsSeparator", event.target.value)}
            >
              {SEPARATOR_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Decimal separator">
            <Select
              value={draft.decimalSeparator}
              disabled={!isAdmin}
              onChange={(event) => update("decimalSeparator", event.target.value)}
            >
              {SEPARATOR_OPTIONS.filter((item) => item.value !== " ").map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Currency symbol">
            <Select
              value={draft.currencyPosition}
              disabled={!isAdmin}
              onChange={(event) => update("currencyPosition", event.target.value as "before" | "after")}
            >
              <option value="before">Before amount</option>
              <option value="after">After amount</option>
            </Select>
          </Field>

          <Field label="Fiscal year starts in">
            <Select
              value={String(draft.fiscalYearStartMonth)}
              disabled={!isAdmin}
              onChange={(event) => update("fiscalYearStartMonth", Number(event.target.value))}
            >
              {MONTHS.map((month, index) => (
                <option key={month} value={index + 1}>
                  {month}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="form-grid" style={{ marginTop: 20 }}>
          <div className="field">
            <span className="field-label">Brand color</span>
            <div className="inline" style={{ gap: 8 }}>
              <input
                type="color"
                value={draft.brandColor}
                disabled={!isAdmin}
                aria-label="Workspace brand color"
                style={{ width: 44, height: 34, padding: 2, border: "1px solid var(--input-border)", borderRadius: 3 }}
                onChange={(event) => update("brandColor", event.target.value)}
              />
              <TextInput
                value={draft.brandColor}
                disabled={!isAdmin}
                aria-label="Workspace brand color hex value"
                onChange={(event) => update("brandColor", event.target.value)}
              />
            </div>
            <span className="field-hint">Accent used for navigation highlights and buttons.</span>
          </div>

          <div className="field">
            <span className="field-label">Workspace logo</span>
            <div className="inline" style={{ gap: 10, flexWrap: "wrap" }}>
              {draft.logoDataUrl ? (
                <img
                  src={draft.logoDataUrl}
                  alt="Workspace logo preview"
                  style={{ height: 34, maxWidth: 150, objectFit: "contain", background: "var(--surface)", padding: 4, border: "1px solid var(--border)", borderRadius: 3 }}
                />
              ) : (
                <span className="small muted">No logo uploaded.</span>
              )}
              <label className="btn btn-outline btn-sm" style={{ cursor: isAdmin ? "pointer" : "not-allowed" }}>
                <ImagePlus size={14} />
                Upload
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  disabled={!isAdmin}
                  style={{ display: "none" }}
                  onChange={(event) => {
                    uploadLogo(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </label>
              {draft.logoDataUrl && isAdmin ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={14} />}
                  onClick={() => update("logoDataUrl", null)}
                >
                  Remove
                </Button>
              ) : null}
            </div>
            <span className="field-hint">PNG, JPEG, WebP or GIF up to 120 KB.</span>
          </div>
        </div>

        <div className="settings-card" style={{ background: "var(--surface)", marginTop: 20, boxShadow: "none" }}>
          <h3 className="section-title">Notification defaults</h3>
          <p className="small muted" style={{ marginBottom: 10 }}>
            Control which in-app reminders are enabled for workspace members.
          </p>
          <div className="stack gap-8">
            {[
              {
                key: "notifyTaskDue" as const,
                label: "Overdue task reminders",
                description: "Show overdue tasks in the notification menu.",
              },
              {
                key: "notifyDealAssigned" as const,
                label: "Deal assignment alerts",
                description: "Notify a member when a deal is assigned to them.",
              },
              {
                key: "notifyInbox" as const,
                label: "Inbox assignment alerts",
                description: "Notify a member when a conversation is assigned to them.",
              },
            ].map((item) => (
              <label key={item.key} className="row-between" style={{ gap: 12, cursor: isAdmin ? "pointer" : "default" }}>
                <span>
                  <span className="strong small" style={{ display: "block" }}>{item.label}</span>
                  <span className="tiny muted">{item.description}</span>
                </span>
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={draft[item.key]}
                  disabled={!isAdmin}
                  onChange={(event) => update(item.key, event.target.checked)}
                />
              </label>
            ))}
          </div>
        </div>

        <div className="inline" style={{ gap: 8, marginTop: 18, justifyContent: "flex-end" }}>
          {!isAdmin ? <span className="small muted">Only administrators can change workspace preferences.</span> : null}
          <Button
            variant="primary"
            icon={<Save size={14} />}
            loading={saving}
            disabled={!isAdmin}
            onClick={() => void save()}
          >
            Save preferences
          </Button>
        </div>
      </div>
    </div>
  );
}
