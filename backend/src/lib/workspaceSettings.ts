import type { Prisma } from "@prisma/client";
import { prismaUnscoped } from "./prisma";

/** Curated ISO 4217 currencies offered in workspace settings. */
export const WORKSPACE_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "CAD",
  "AUD",
  "NZD",
  "CHF",
  "JPY",
  "CNY",
  "INR",
  "SGD",
  "AED",
  "SEK",
  "ZAR",
  "BRL",
  "MXN",
] as const;

export type WorkspaceCurrency = (typeof WORKSPACE_CURRENCIES)[number];

export const WORKSPACE_DATE_FORMATS = [
  "MMM d, yyyy",
  "MM/dd/yyyy",
  "dd/MM/yyyy",
  "yyyy-MM-dd",
  "d MMM yyyy",
] as const;

export type WorkspaceDateFormat = (typeof WORKSPACE_DATE_FORMATS)[number];

export const WORKSPACE_SETTINGS_SELECT = {
  id: true,
  name: true,
  slug: true,
  teamScoping: true,
  requireMfaForAdmins: true,
  currency: true,
  timezone: true,
  dateFormat: true,
  timeFormat: true,
  weekStartsOn: true,
  currencyDecimals: true,
  thousandsSeparator: true,
  decimalSeparator: true,
  currencyPosition: true,
  fiscalYearStartMonth: true,
  brandColor: true,
  logoDataUrl: true,
  notifyDealAssigned: true,
  notifyTaskDue: true,
  notifyInbox: true,
  mailboxSendMode: true,
} satisfies Prisma.WorkspaceSelect;

export type WorkspaceSettings = Prisma.WorkspaceGetPayload<{
  select: typeof WORKSPACE_SETTINGS_SELECT;
}>;

export const WORKSPACE_TIMEZONES = (() => {
  try {
    const values = Intl.supportedValuesOf("timeZone");
    if (values.length > 0) return values;
  } catch {
    /* older runtimes fall back to a small practical list */
  }
  return [
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "America/Toronto",
    "America/Sao_Paulo",
    "Europe/London",
    "Europe/Dublin",
    "Europe/Paris",
    "Europe/Berlin",
    "Europe/Madrid",
    "Europe/Amsterdam",
    "Africa/Johannesburg",
    "Asia/Dubai",
    "Asia/Kolkata",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Sydney",
    "Pacific/Auckland",
    "UTC",
  ];
})();

export function isWorkspaceCurrency(value: string): value is WorkspaceCurrency {
  return (WORKSPACE_CURRENCIES as readonly string[]).includes(value);
}

export function isWorkspaceDateFormat(value: string): value is WorkspaceDateFormat {
  return (WORKSPACE_DATE_FORMATS as readonly string[]).includes(value);
}

export function isValidWorkspaceTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export async function getWorkspaceSettings(workspaceId: string): Promise<WorkspaceSettings | null> {
  return prismaUnscoped.workspace.findUnique({
    where: { id: workspaceId },
    select: WORKSPACE_SETTINGS_SELECT,
  });
}
