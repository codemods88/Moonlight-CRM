import { prismaUnscoped } from "./prisma";

export type WorkspaceBehaviorSettings = {
  currency: string;
  currencyDecimals: number;
  thousandsSeparator: string;
  decimalSeparator: string;
  currencyPosition: string;
  weekStartsOn: number;
  fiscalYearStartMonth: number;
  notifyDealAssigned: boolean;
  notifyTaskDue: boolean;
  notifyInbox: boolean;
};

export const DEFAULT_BEHAVIOR_SETTINGS: WorkspaceBehaviorSettings = {
  currency: "USD",
  currencyDecimals: 0,
  thousandsSeparator: ",",
  decimalSeparator: ".",
  currencyPosition: "before",
  weekStartsOn: 0,
  fiscalYearStartMonth: 1,
  notifyDealAssigned: true,
  notifyTaskDue: true,
  notifyInbox: true,
};

/** Loads the workspace settings that affect server-rendered text and reports. */
export async function getWorkspaceBehavior(
  workspaceId: string | null | undefined,
): Promise<WorkspaceBehaviorSettings> {
  if (!workspaceId) return DEFAULT_BEHAVIOR_SETTINGS;
  const workspace = await prismaUnscoped.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      currency: true,
      currencyDecimals: true,
      thousandsSeparator: true,
      decimalSeparator: true,
      currencyPosition: true,
      weekStartsOn: true,
      fiscalYearStartMonth: true,
      notifyDealAssigned: true,
      notifyTaskDue: true,
      notifyInbox: true,
    },
  });
  return { ...DEFAULT_BEHAVIOR_SETTINGS, ...workspace };
}

function currencySymbol(currency: string): string {
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "symbol",
    }).formatToParts(0);
    return parts.find((part) => part.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

/**
 * Formats an integer amount using the workspace display settings. This is a
 * display change only: it never converts or rewrites stored amounts.
 */
export function formatWorkspaceMoney(
  value: number | null | undefined,
  settings: WorkspaceBehaviorSettings,
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  const decimals = Math.max(0, Math.min(3, Math.round(settings.currencyDecimals || 0)));
  const absolute = Math.abs(value).toFixed(decimals);
  const [whole, fraction] = absolute.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, settings.thousandsSeparator || ",");
  const number = `${grouped}${fraction ? `${settings.decimalSeparator || "."}${fraction}` : ""}`;
  const sign = value < 0 ? "-" : "";
  const symbol = currencySymbol(settings.currency || "USD");
  return settings.currencyPosition === "after"
    ? `${sign}${number} ${symbol}`
    : `${sign}${symbol}${number}`;
}

/** The first UTC day of the current fiscal year for a 1-based start month. */
export function fiscalYearStart(now: Date, startMonth: number): Date {
  const month = Math.max(1, Math.min(12, Math.round(startMonth || 1)));
  const year = now.getUTCMonth() + 1 < month ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  return new Date(Date.UTC(year, month - 1, 1));
}
