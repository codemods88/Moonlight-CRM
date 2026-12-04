import dns from "node:dns/promises";
import { HttpError } from "./http";
import { boolValue, emailAddress, intValue, optionalString, requiredString } from "./validate";

export type MailboxInput = {
  name: string;
  email: string;
  fromName: string;
  replyTo: string | null;
  username: string;
  password?: string;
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

function hostValue(value: unknown, field: string): string {
  const host = requiredString(value, field, 255).toLowerCase();
  if (!HOST_PATTERN.test(host) || host.includes("..")) {
    throw new HttpError(400, `${field} must be a valid hostname or IP address.`);
  }
  return host;
}

function privateAddress(address: string): boolean {
  if (address === "::1" || address === "0:0:0:0:0:0:0:1") return true;
  if (/^(fc|fd|fe8|fe9|fea|feb)/i.test(address)) return true;
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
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

export function parseMailboxInput(body: unknown, requirePassword: boolean): MailboxInput {
  const source = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const password = source.password === undefined || source.password === null ? undefined : String(source.password);
  if (requirePassword && !password) throw new HttpError(400, "Mailbox password is required.");
  if (password !== undefined && (password.length < 1 || password.length > 500)) {
    throw new HttpError(400, "Mailbox password must be between 1 and 500 characters.");
  }
  const smtpSecure = boolValue(source.smtpSecure, false);
  const imapSecure = boolValue(source.imapSecure, true);
  const folder = optionalString(source.folder, "IMAP folder", 120) ?? "INBOX";
  const replyTo = optionalString(source.replyTo, "Reply-to address", 200);
  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) {
    throw new HttpError(400, "Enter a valid reply-to address.");
  }
  return {
    name: requiredString(source.name, "Mailbox name", 80),
    email: emailAddress(source.email),
    fromName: requiredString(source.fromName, "From name", 120),
    replyTo,
    username: requiredString(source.username, "Mailbox username", 200),
    password,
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
