import dns from "node:dns/promises";
import { HttpError } from "./http";
import { boolValue, emailAddress, intValue, optionalString, requiredString } from "./validate";
import { normalizeBlockEntry, parseSpamBlocklist } from "../services/mailboxSpam";

export const MAILBOX_AUTH_TYPES = ["password", "oauth"] as const;
export const ROUTING_STRATEGIES = ["none", "round_robin", "team"] as const;

export type MailboxInput = {
  name: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  password?: string;
  authType: string;
  signature: string | null;
  aliases: string[] | null;
  sentFolder: string;
  draftsFolder: string;
  syncSent: boolean;
  syncDrafts: boolean;
  syncReadState: boolean;
  maxPerHour: number | null;
  maxPerDay: number | null;
  backfillDays: number | null;
  spamThreshold: number;
  spamBlocklist: string[] | null;
  routingStrategy: string;
  routingTeamId: string | null;
  slaFirstResponseMinutes: number | null;
  slaNextResponseMinutes: number | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
  enabled: boolean;
  isDefault: boolean;
  syncEnabled: boolean;
  ignoreAutoReplies: boolean;
};

export type MailboxPublicRow = {
  id: string;
  name: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  authType: string;
  signature: string | null;
  aliases: string | null;
  sentFolder: string;
  draftsFolder: string;
  syncSent: boolean;
  syncDrafts: boolean;
  syncReadState: boolean;
  maxPerHour: number | null;
  maxPerDay: number | null;
  backfillDays: number | null;
  spamThreshold: number;
  spamBlocklist: string | null;
  routingStrategy: string;
  routingTeamId: string | null;
  slaFirstResponseMinutes: number | null;
  slaNextResponseMinutes: number | null;
  deliverabilityReport: string | null;
  deliverabilityCheckedAt: Date | null;
  oauthProvider: string | null;
  oauthRefreshCiphertext?: string | null;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  folder: string;
  enabled: boolean;
  isDefault: boolean;
  syncEnabled: boolean;
  ignoreAutoReplies: boolean;
  lastSyncAt: Date | null;
  lastSyncError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hostValue(value: unknown, field: string): string {
  const host = requiredString(value, field, 255).toLowerCase();
  if (!HOST_PATTERN.test(host) || host.includes("..")) {
    throw new HttpError(400, `${field} must be a valid hostname or IP address.`);
  }
  return host;
}

function privateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::" || lower === "::1" || lower === "0:0:0:0:0:0:0:1") return true;
  // IPv4-mapped IPv6 addresses must be checked against the IPv4 rules.
  if (lower.startsWith("::ffff:")) return privateAddress(lower.slice("::ffff:".length));
  if (/^(fc|fd|fe8|fe9|fea|feb)/i.test(lower)) return true;
  const parts = lower.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    parts[0] === 0 ||
    (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) ||
    (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) ||
    (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) ||
    (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) ||
    parts[0] >= 224
  );
}

/** Rejects localhost, metadata endpoints and private network ranges before outbound connections. */
export async function assertSafeMailHost(host: string): Promise<void> {
  if (process.env.MAILBOX_ALLOW_PRIVATE_HOSTS === "true") return;
  if (["localhost", "localhost.localdomain"].includes(host)) {
    throw new HttpError(400, "Localhost cannot be used as a mailbox host.");
  }
  const literal = /^[0-9.]+$/.test(host) || host.includes(":");
  let addresses: string[];
  if (literal) {
    addresses = [host];
  } else {
    try {
      addresses = (await dns.lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
    } catch {
      throw new HttpError(400, `Could not resolve ${host}. Check the mailbox hostname.`);
    }
  }
  if (!addresses.length || addresses.some(privateAddress)) {
    throw new HttpError(400, "Mailbox hosts must resolve to a public network address.");
  }
}

function optionalMinutes(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  return intValue(value, field, 1, 60 * 24 * 30);
}

function optionalCount(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === "") return null;
  return intValue(value, field, 1, 100_000);
}

function spamBlocklist(value: unknown): string[] | null {
  if (value === undefined || value === null || value === "") return null;
  const raw = Array.isArray(value)
    ? value.map((entry) => String(entry))
    : String(value).split(/[\n,]+/);
  const entries: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry.trim()) continue;
    const normalized = normalizeBlockEntry(entry);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    entries.push(normalized);
    if (entries.length >= 200) break;
  }
  return entries.length ? entries : null;
}

function aliasList(value: unknown): string[] | null {
  if (value === undefined || value === null || value === "") return null;
  const raw = Array.isArray(value)
    ? value.map((entry) => String(entry))
    : String(value).split(/[\s,]+/);
  const aliases = [...new Set(raw.map((entry) => entry.trim().toLowerCase()).filter(Boolean))];
  if (aliases.length > 20) throw new HttpError(400, "A mailbox can have at most 20 aliases.");
  for (const alias of aliases) {
    if (!EMAIL_PATTERN.test(alias)) throw new HttpError(400, `Enter a valid alias address: ${alias}`);
  }
  return aliases.length ? aliases : null;
}

export function parseMailboxInput(body: unknown, requirePassword: boolean): MailboxInput {
  const source = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const authType = source.authType === "oauth" ? "oauth" : "password";
  const password = source.password === undefined || source.password === null ? undefined : String(source.password);
  if (requirePassword && authType === "password" && !password) {
    throw new HttpError(400, "Mailbox password is required.");
  }
  if (password !== undefined && (password.length < 1 || password.length > 500)) {
    throw new HttpError(400, "Mailbox password must be between 1 and 500 characters.");
  }
  const smtpSecure = boolValue(source.smtpSecure, false);
  const imapSecure = boolValue(source.imapSecure, true);
  const folder = optionalString(source.folder, "IMAP folder", 120) ?? "INBOX";
  const replyTo = optionalString(source.replyTo, "Reply-to address", 200);
  if (replyTo && !EMAIL_PATTERN.test(replyTo)) {
    throw new HttpError(400, "Enter a valid reply-to address.");
  }
  const routingStrategy = String(source.routingStrategy ?? "none");
  if (!ROUTING_STRATEGIES.includes(routingStrategy as (typeof ROUTING_STRATEGIES)[number])) {
    throw new HttpError(400, "Choose a valid mailbox routing strategy.");
  }
  const routingTeamId = optionalString(source.routingTeamId, "Routing team", 60);
  if (routingStrategy === "team" && !routingTeamId) {
    throw new HttpError(400, "Choose a team for team routing.");
  }
  const signature = optionalString(source.signature, "Signature", 2000);
  return {
    name: requiredString(source.name, "Mailbox name", 80),
    email: emailAddress(source.email),
    fromName: requiredString(source.fromName, "From name", 120),
    replyTo,
    username: requiredString(source.username, "Mailbox username", 200),
    password,
    authType,
    signature,
    aliases: aliasList(source.aliases),
    sentFolder: optionalString(source.sentFolder, "Sent folder", 120) ?? "Sent",
    draftsFolder: optionalString(source.draftsFolder, "Drafts folder", 120) ?? "Drafts",
    syncSent: boolValue(source.syncSent, true),
    syncDrafts: boolValue(source.syncDrafts, true),
    syncReadState: boolValue(source.syncReadState, true),
    maxPerHour: optionalCount(source.maxPerHour, "Hourly sending limit"),
    maxPerDay: optionalCount(source.maxPerDay, "Daily sending limit"),
    backfillDays:
      source.backfillDays === undefined || source.backfillDays === null || source.backfillDays === ""
        ? null
        : intValue(source.backfillDays, "Initial backfill days", 1, 3650),
    spamThreshold:
      source.spamThreshold === undefined || source.spamThreshold === null || source.spamThreshold === ""
        ? 6
        : intValue(source.spamThreshold, "Spam quarantine threshold", 1, 10),
    spamBlocklist: spamBlocklist(source.spamBlocklist),
    routingStrategy,
    routingTeamId,
    slaFirstResponseMinutes: optionalMinutes(source.slaFirstResponseMinutes, "First response target"),
    slaNextResponseMinutes: optionalMinutes(source.slaNextResponseMinutes, "Next response target"),
    smtpHost: hostValue(source.smtpHost, "SMTP host"),
    smtpPort: intValue(source.smtpPort ?? 587, "SMTP port", 1, 65535),
    smtpSecure,
    imapHost: hostValue(source.imapHost, "IMAP host"),
    imapPort: intValue(source.imapPort ?? 993, "IMAP port", 1, 65535),
    imapSecure,
    folder,
    enabled: boolValue(source.enabled, true),
    isDefault: boolValue(source.isDefault, false),
    syncEnabled: boolValue(source.syncEnabled, true),
    ignoreAutoReplies: boolValue(source.ignoreAutoReplies, true),
  };
}

export function serializeMailbox(row: MailboxPublicRow & { passwordCiphertext?: string }) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    fromName: row.fromName,
    replyTo: row.replyTo,
    username: row.username,
    authType: row.authType,
    signature: row.signature,
    aliases: row.aliases ? (JSON.parse(row.aliases) as string[]) : [],
    sentFolder: row.sentFolder,
    draftsFolder: row.draftsFolder,
    syncSent: row.syncSent,
    syncDrafts: row.syncDrafts,
    syncReadState: row.syncReadState,
    maxPerHour: row.maxPerHour,
    maxPerDay: row.maxPerDay,
    backfillDays: row.backfillDays,
    spamThreshold: row.spamThreshold,
    spamBlocklist: parseSpamBlocklist(row.spamBlocklist),
    routingStrategy: row.routingStrategy,
    routingTeamId: row.routingTeamId,
    slaFirstResponseMinutes: row.slaFirstResponseMinutes,
    slaNextResponseMinutes: row.slaNextResponseMinutes,
    deliverabilityReport: row.deliverabilityReport ? (JSON.parse(row.deliverabilityReport) as unknown) : null,
    deliverabilityCheckedAt: row.deliverabilityCheckedAt,
    oauthProvider: row.oauthProvider,
    oauthConnected: Boolean(row.oauthRefreshCiphertext),
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    folder: row.folder,
    enabled: row.enabled,
    isDefault: row.isDefault,
    syncEnabled: row.syncEnabled,
    ignoreAutoReplies: row.ignoreAutoReplies,
    hasPassword: Boolean(row.passwordCiphertext),
    lastSyncAt: row.lastSyncAt,
    lastSyncError: row.lastSyncError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
