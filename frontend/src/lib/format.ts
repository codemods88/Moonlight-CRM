const DEFAULT_FORMAT: WorkspaceFormatSettings = {
  currency: "USD",
  timezone: "America/Los_Angeles",
  dateFormat: "MMM d, yyyy",
  timeFormat: "12h",
  weekStartsOn: 0,
  currencyDecimals: 0,
  thousandsSeparator: ",",
  decimalSeparator: ".",
  currencyPosition: "before",
  fiscalYearStartMonth: 1,
  brandColor: "#FF7A59",
  logoDataUrl: null,
  notifyDealAssigned: true,
  notifyTaskDue: true,
  notifyInbox: true,
};

export type WorkspaceFormatSettings = {
  currency: string;
  timezone: string;
  dateFormat: string;
  timeFormat: "12h" | "24h";
  weekStartsOn: number;
  currencyDecimals: number;
  thousandsSeparator: string;
  decimalSeparator: string;
  currencyPosition: "before" | "after";
  fiscalYearStartMonth: number;
  brandColor: string;
  logoDataUrl: string | null;
  notifyDealAssigned: boolean;
  notifyTaskDue: boolean;
  notifyInbox: boolean;
};

let workspaceFormat: WorkspaceFormatSettings = { ...DEFAULT_FORMAT };
const currencySymbols = new Map<string, string>();

/** Applies workspace preferences to all subsequent formatting calls. */
export function configureWorkspaceFormat(settings?: Partial<WorkspaceFormatSettings> | null): void {
  workspaceFormat = settings ? { ...DEFAULT_FORMAT, ...settings } : { ...DEFAULT_FORMAT };
}

export function getWorkspaceFormat(): WorkspaceFormatSettings {
  return workspaceFormat;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function validTimeZone(zone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return DEFAULT_FORMAT.timezone;
  }
}

function dateParts(date: Date): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: validTimeZone(workspaceFormat.timezone),
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
  };
}

export function formatDate(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  const timeZone = validTimeZone(workspaceFormat.timezone);
  const parts = dateParts(date);
  switch (workspaceFormat.dateFormat) {
    case "MM/dd/yyyy":
      return `${parts.month}/${parts.day}/${parts.year}`;
    case "dd/MM/yyyy":
      return `${parts.day}/${parts.month}/${parts.year}`;
    case "yyyy-MM-dd":
      return `${parts.year}-${parts.month}-${parts.day}`;
    case "d MMM yyyy":
      return new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone,
      }).format(date);
    case "MMM d, yyyy":
    default:
      return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone,
      }).format(date);
  }
}

export function formatTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: workspaceFormat.timeFormat !== "24h",
    timeZone: validTimeZone(workspaceFormat.timezone),
  }).format(date);
}

export function formatMonthYear(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: validTimeZone(workspaceFormat.timezone),
  }).format(date);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return `${formatDate(date)}, ${formatTime(date)}`;
}

function zoneAbbreviation(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: validTimeZone(workspaceFormat.timezone),
    timeZoneName: "short",
  }).formatToParts(date);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
}

export function formatDateTimeZone(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return `${formatDate(date)} at ${formatTime(date)} ${zoneAbbreviation(date)}`.trim();
}

function formatNumeric(value: number, decimals: number): string {
  const rounded = Number.isFinite(value) ? value : 0;
  const raw = Math.abs(rounded).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const [whole, fraction] = raw.split(".");
  const thousands = workspaceFormat.thousandsSeparator || ",";
  const decimal = workspaceFormat.decimalSeparator || ".";
  const formattedWhole = whole.replace(/,/g, thousands);
  return fraction ? `${formattedWhole}${decimal}${fraction}` : formattedWhole;
}

function currencySymbol(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (currencySymbols.has(normalized)) return currencySymbols.get(normalized) ?? "$";
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: normalized,
      currencyDisplay: "symbol",
    }).formatToParts(0);
    const symbol = parts.find((part) => part.type === "currency")?.value ?? normalized;
    currencySymbols.set(normalized, symbol);
    return symbol;
  } catch {
    currencySymbols.set(normalized, normalized);
    return normalized;
  }
}

export function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  const decimals = Math.max(0, Math.min(3, Math.round(workspaceFormat.currencyDecimals)));
  const amount = formatNumeric(value, decimals);
  const symbol = currencySymbol(workspaceFormat.currency);
  const sign = value < 0 ? "-" : "";
  return workspaceFormat.currencyPosition === "after"
    ? `${sign}${amount} ${symbol}`
    : `${sign}${symbol}${amount}`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "--";
  return `${value < 0 ? "-" : ""}${formatNumeric(Math.round(value), 0)}`;
}

export function formatRelativeActivity(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "No activity yet";
  const days = Math.floor((Date.now() - date.getTime()) / 86400000);
  if (days <= 0) return "Active today";
  if (days === 1) return "No activity for 1 day";
  return `No activity for ${days} days`;
}

export function relativeFuture(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "";
  const diffDays = Math.floor((date.getTime() - Date.now()) / 86400000);
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "tomorrow";
  if (diffDays === -1) return "yesterday";
  if (diffDays > 1) return `in ${diffDays} days`;
  return `${Math.abs(diffDays)} days ago`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function fullName(person: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  if (!person) return "--";
  return `${person.firstName ?? ""} ${person.lastName ?? ""}`.trim() || "--";
}

export function titleCase(value: string): string {
  return value.replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

export function dueLabel(value: string | Date | null | undefined): { text: string; overdue: boolean } {
  const date = toDate(value);
  if (!date) return { text: "--", overdue: false };
  // Due dates are calendar dates in the workspace timezone. Comparing the
  // formatted day parts avoids shifting UTC midnight into the previous day.
  const dueParts =
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? { year: value.slice(0, 4), month: value.slice(5, 7), day: value.slice(8, 10) }
      : dateParts(date);
  const todayParts = dateParts(new Date());
  const dueDay = Date.UTC(Number(dueParts.year), Number(dueParts.month) - 1, Number(dueParts.day));
  const todayDay = Date.UTC(
    Number(todayParts.year),
    Number(todayParts.month) - 1,
    Number(todayParts.day),
  );
  const diff = Math.round((dueDay - todayDay) / 86400000);
  if (diff < 0) return { text: `${Math.abs(diff)}d overdue`, overdue: true };
  if (diff === 0) return { text: "Due today", overdue: false };
  if (diff === 1) return { text: "Due tomorrow", overdue: false };
  return { text: formatDate(date), overdue: false };
}

export function localDateInput(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function toIsoFromDateInput(value: string): string {
  if (!value) return new Date().toISOString();
  const date = new Date(`${value}T09:00:00`);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

export function addBusinessDays(days: number): string {
  const date = new Date();
  let added = 0;
  while (added < days) {
    date.setDate(date.getDate() + 1);
    const day = date.getDay();
    if (day !== 0 && day !== 6) added += 1;
  }
  return date.toISOString().slice(0, 10);
}

export function truncate(text: string, max = 120): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
