import { HttpError } from "./http";

export function requiredString(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `${field} is required.`);
  }
  return value.trim().slice(0, max);
}

export function optionalString(value: unknown, field: string, max = 500): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `${field} is too long.`);
  return trimmed || null;
}

export function emailAddress(value: unknown): string {
  const email = requiredString(value, "Email address", 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

/** Accepts an array or a comma/semicolon-separated string of addresses. */
export function emailList(value: unknown, field: string, max = 20): string[] {
  if (value === undefined || value === null || value === "") return [];
  const entries = (Array.isArray(value) ? value : String(value).split(/[,;\n]/)).filter(
    (entry) => String(entry).trim().length > 0,
  );
  const emails = [...new Set(entries.map((entry) => emailAddress(entry)))];
  if (emails.length > max) throw new HttpError(400, `Add ${max} or fewer ${field} recipients.`);
  return emails;
}

export function phoneNumber(value: unknown): string | null {
  const phone = optionalString(value, "Phone number", 40);
  if (!phone) return null;
  if (!/^[0-9+()\-.\s]{7,40}$/.test(phone)) {
    throw new HttpError(400, "Enter a valid phone number.");
  }
  return phone;
}

export function enumValue<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new HttpError(400, `${field} must be one of: ${allowed.join(", ")}.`);
  }
  return value as T;
}

export function optionalEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T | null {
  if (value === undefined || value === null || value === "") return null;
  return enumValue(value, allowed, field);
}

export function intValue(value: unknown, field: string, min = 0, max = 1000000000): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new HttpError(400, `${field} must be a whole number.`);
  }
  if (parsed < min || parsed > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max}.`);
  }
  return parsed;
}

export function dateValue(value: unknown, field: string): Date {
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new HttpError(400, `${field} is required.`);
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `Enter a valid date for ${field}.`);
  return date;
}

export function optionalDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null || value === "") return null;
  return dateValue(value, field);
}

export function boolValue(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

export function idList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new HttpError(400, "Select at least one record.");
  }
  const ids = [...new Set(value as string[])].filter(Boolean);
  if (!ids.length) throw new HttpError(400, "Select at least one record.");
  if (ids.length > 500) throw new HttpError(400, "Select 500 records or fewer at a time.");
  return ids;
}
