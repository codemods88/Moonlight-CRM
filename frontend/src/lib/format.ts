const TZ = "America/Los_Angeles";

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: TZ }).format(date);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: TZ,
  }).format(date);
}

function zoneAbbreviation(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "short" }).formatToParts(date);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? "PT";
}

export function formatDateTimeZone(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  const datePart = formatDate(date);
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: TZ,
  }).format(date);
  return `${datePart} at ${timePart} ${zoneAbbreviation(date)}`;
}

export function formatTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "--";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ }).format(date);
}

export function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "--";
  return Math.round(value).toLocaleString("en-US");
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
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(date);
  due.setHours(0, 0, 0, 0);
  const diff = Math.round((due.getTime() - today.getTime()) / 86400000);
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
