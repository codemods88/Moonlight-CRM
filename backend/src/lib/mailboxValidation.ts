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

/** Expands integer and short IPv4 forms using inet_aton semantics. */
function ipv4Parts(address: string): number[] | null {
  if (/^\d+$/.test(address)) {
    const value = Number(address);
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null;
    return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  }
  const raw = address.split(".");
  if (raw.length < 1 || raw.length > 4) return null;
  const parts = raw.map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) return null;
  if (parts.length === 1) {
    return parts[0] <= 0xffffffff
      ? [(parts[0] >>> 24) & 255, (parts[0] >>> 16) & 255, (parts[0] >>> 8) & 255, parts[0] & 255]
      : null;
  }
  if (parts.length === 2) {
    const [a, b] = parts;
    if (a > 255 || b > 0xffffff) return null;
    return [a, (b >>> 16) & 255, (b >>> 8) & 255, b & 255];
  }
  if (parts.length === 3) {
    const [a, b, c] = parts;
    if (a > 255 || b > 255 || c > 0xffff) return null;
    return [a, b, (c >>> 8) & 255, c & 255];
  }
  const [a, b, c, d] = parts;
  if ([a, b, c, d].some((part) => part > 255)) return null;
  return [a, b, c, d];
}

/** Parses any canonical or zero-padded IPv6 form, including embedded IPv4. */
function ipv6Bytes(address: string): number[] | null {
  let value = address.toLowerCase();
  if (value.includes(".")) {
    const index = value.lastIndexOf(":");
    const embedded = ipv4Parts(value.slice(index + 1));
    if (!embedded) return null;
    value = `${value.slice(0, index + 1)}${((embedded[0] << 8) | embedded[1]).toString(16)}:${((embedded[2] << 8) | embedded[3]).toString(16)}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (!left.length && !right.length) return Array.from({ length: 16 }, () => 0);
  if (halves.length === 1 ? left.length !== 8 : left.length + right.length > 8) return null;
  const groups = [
    ...left,
    ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"),
    ...right,
  ];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.flatMap((group) => {
    const value = parseInt(group, 16);
    return [value >> 8, value & 255];
  });
}

function ipv4FromBytes(bytes: number[]): string {
  return bytes.join(".");
}

function privateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  const v6 = ipv6Bytes(lower);
  if (v6) {
    const zeroPrefix = v6.slice(0, 12).every((byte) => byte === 0);
    if (zeroPrefix && v6.slice(12).every((byte) => byte === 0)) return true;
    if (zeroPrefix && v6[15] === 1) return true;
    if (v6[0] === 0xfc || v6[0] === 0xfd) return true;
    if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0x80) return true;
    if (v6[0] === 0xfe && (v6[1] & 0xc0) === 0xc0) return true;
    const mapped = v6.slice(0, 10).every((byte) => byte === 0) && v6[10] === 0xff && v6[11] === 0xff;
    if (mapped) return privateAddress(ipv4FromBytes(v6.slice(12)));
    const nat64 = v6[0] === 0x00 && v6[1] === 0x64 && v6[2] === 0xff && v6[3] === 0x9b;
    if (nat64 && v6.slice(4, 12).every((byte) => byte === 0)) {
      return privateAddress(ipv4FromBytes(v6.slice(12)));
    }
    // IPv4-compatible ::/96 addresses (other than :: and ::1) embed IPv4.
    if (zeroPrefix) return privateAddress(ipv4FromBytes(v6.slice(12)));
    return false;
  }
  const parts = ipv4Parts(lower);
  if (!parts) return false;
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
