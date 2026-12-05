import crypto from "node:crypto";
import { prisma } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { readAttachmentBytes } from "./attachmentStore";

export const MAX_EXPORT_CONVERSATIONS = 2_000;
export const MAX_EXPORT_MESSAGES = 20_000;
export const MAX_EXPORT_ATTACHMENTS = 5_000;
export const MAX_EXPORT_BYTES = 500 * 1024 * 1024;

export type MailboxExportLimits = {
  conversations?: number;
  messages?: number;
  attachments?: number;
  bytes?: number;
};

export type MailboxExportOptions = {
  workspaceId?: string;
  limits?: MailboxExportLimits;
};

export type MailboxExportCounts = {
  conversations: number;
  messages: number;
  attachments: number;
  attachmentBytes: number;
  contacts: number;
};

export type MailboxExportMetadata = {
  mailbox: { id: string; name: string; email: string };
  exportedAt: string;
  counts: MailboxExportCounts;
  manifestSha256: string;
  filename: string;
};

export type MailboxExportResult = {
  stream: ReadableStream<Uint8Array>;
  metadata: MailboxExportMetadata;
};

type AttachmentEntry = {
  id: string;
  messageId: string;
  path: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string | null;
  scanStatus: string;
  scanDetail: string | null;
  included: boolean;
  detail: string | null;
  storageKey: string | null;
};

type AttachmentRow = {
  id: string;
  messageId: string;
  filename: string;
  contentType: string;
  size: number;
  storageKey: string | null;
  sha256: string | null;
  scanStatus: string;
  scanDetail: string | null;
};

type MessageExport = Record<string, unknown> & {
  id: string;
  conversationId: string;
  attachments: AttachmentEntry[];
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function stripTraversal(value: string): string {
  return value
    .split(/[\\/]/)
    .filter((part) => part && part !== "." && part !== "..")
    .pop() ?? "";
}

/** One path component only: no slashes, controls, quotes or reserved names. */
export function safeExportFilename(value: string, fallback = "attachment"): string {
  const base = stripTraversal(String(value ?? ""))
    .normalize("NFKD")
    // Control characters are exactly what must be stripped from ZIP entry names.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120)
    .trim();
  if (!base || base === "." || base === "..") return fallback;
  return base;
}

function safePathId(value: string): string {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120) || "item";
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function checkCap(label: string, actual: number, limit: number): void {
  if (actual > limit) {
    throw new HttpError(
      413,
      `This mailbox export exceeds the ${label} limit (${limit.toLocaleString()}). Narrow the mailbox or contact support for a larger export.`,
    );
  }
}

function attachmentPath(messageId: string, index: number, filename: string): string {
  return `attachments/${safePathId(messageId)}/${index}-${safeExportFilename(filename)}`;
}

function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value & 0xffff);
  return buffer;
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0);
  return buffer;
}

function localHeader(input: {
  name: Buffer;
  crc: number;
  size: number;
  time: number;
  date: number;
}): Buffer {
  return Buffer.concat([
    u32(0x04034b50),
    u16(20),
    u16(0x0800), // UTF-8 names
    u16(0), // stored
    u16(input.time),
    u16(input.date),
    u32(input.crc),
    u32(input.size),
    u32(input.size),
    u16(input.name.length),
    u16(0),
    input.name,
  ]);
}

type CentralRecord = {
  name: Buffer;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
};

function centralHeader(record: CentralRecord): Buffer {
  return Buffer.concat([
    u32(0x02014b50),
    u16(20),
    u16(20),
    u16(0x0800),
    u16(0),
    u16(record.time),
    u16(record.date),
    u32(record.crc),
    u32(record.size),
    u32(record.size),
    u16(record.name.length),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    u32(0),
    u32(record.offset),
    record.name,
  ]);
}

function endOfCentralDirectory(input: {
  count: number;
  size: number;
  offset: number;
}): Buffer {
  return Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(input.count),
    u16(input.count),
    u32(input.size),
    u32(input.offset),
    u16(0),
  ]);
}

async function attachmentContent(id: string): Promise<Buffer> {
  const row = await prisma.mailboxAttachment.findUnique({
    where: { id },
    select: { content: true, storageKey: true },
  });
  if (!row) throw new Error("The attachment no longer exists.");
  return readAttachmentBytes(row);
}

function streamFrom(generator: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = generator;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
}

function exportArchiveName(email: string, date: Date): string {
  const slug =
    email
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "mailbox";
  return `moonlight-mailbox-${slug}-${date.toISOString().slice(0, 10)}.zip`;
}

/**
 * Reads the mailbox in bounded pages and returns a store-only ZIP stream. The
 * manifest is the first entry; attachment bytes are only included for clean
 * scans, while every quarantined or unreadable attachment stays in the
 * manifest with its reason. The prepass verifies bytes and hashes them before
 * the manifest is emitted, so a damaged blob cannot silently disappear.
 */
export async function buildMailboxExport(
  mailboxId: string,
  options: MailboxExportOptions = {},
): Promise<MailboxExportResult> {
  const limits = {
    conversations: options.limits?.conversations ?? MAX_EXPORT_CONVERSATIONS,
    messages: options.limits?.messages ?? MAX_EXPORT_MESSAGES,
    attachments: options.limits?.attachments ?? MAX_EXPORT_ATTACHMENTS,
    bytes: options.limits?.bytes ?? MAX_EXPORT_BYTES,
  };
  const mailbox = await prisma.mailbox.findFirst({
    where: { id: mailboxId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}) },
    select: { id: true, name: true, email: true, workspaceId: true },
  });
  if (!mailbox) throw new HttpError(404, "That mailbox could not be found.");

  const conversationWhere = {
    mailboxId: mailbox.id,
    ...(mailbox.workspaceId ? { workspaceId: mailbox.workspaceId } : {}),
  };
  const messageWhere = {
    ...(mailbox.workspaceId ? { workspaceId: mailbox.workspaceId } : {}),
    conversation: conversationWhere,
  };

  const [conversationCount, messageCount, attachmentCount] = await Promise.all([
    prisma.conversation.count({ where: conversationWhere }),
    prisma.message.count({ where: messageWhere }),
    prisma.mailboxAttachment.count({ where: { message: messageWhere } }),
  ]);
  checkCap("conversation", conversationCount, limits.conversations);
  checkCap("message", messageCount, limits.messages);
  checkCap("attachment", attachmentCount, limits.attachments);

  const conversations = await prisma.conversation.findMany({
    where: conversationWhere,
    orderBy: { createdAt: "asc" },
    include: {
      contact: { select: { id: true, firstName: true, lastName: true, email: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          conversationId: true,
          direction: true,
          kind: true,
          body: true,
          authorName: true,
          authorId: true,
          subject: true,
          fromEmail: true,
          toEmail: true,
          ccEmails: true,
          bccEmails: true,
          htmlBody: true,
          inboundAuth: true,
          spamScore: true,
          spamStatus: true,
          spamDetail: true,
          externalId: true,
          status: true,
          seenAt: true,
          imapUid: true,
          imapFolder: true,
          legalHold: true,
          createdAt: true,
        },
      },
    },
  });

  const messageIds = conversations.flatMap((conversation) => conversation.messages.map((message) => message.id));
  // SQLite and Postgres both have placeholder limits, so attachment lookups
  // are chunked instead of sending up to 20,000 ids in one IN clause.
  const attachmentRows: AttachmentRow[] = [];
  for (let index = 0; index < messageIds.length; index += 400) {
    const chunk = messageIds.slice(index, index + 400);
    attachmentRows.push(
      ...(await prisma.mailboxAttachment.findMany({
        where: { messageId: { in: chunk }, ...(mailbox.workspaceId ? { workspaceId: mailbox.workspaceId } : {}) },
        orderBy: [{ messageId: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          messageId: true,
          filename: true,
          contentType: true,
          size: true,
          storageKey: true,
          sha256: true,
          scanStatus: true,
          scanDetail: true,
        },
      })),
    );
  }
  attachmentRows.sort((left, right) => left.messageId.localeCompare(right.messageId));
  if (attachmentRows.length > attachmentCount) {
    throw new HttpError(409, "The mailbox changed while the export was being prepared. Try again.");
  }

  const declaredCleanBytes = attachmentRows
    .filter((row) => row.scanStatus === "clean")
    .reduce((sum, row) => sum + Math.max(0, row.size), 0);
  checkCap("size", declaredCleanBytes, limits.bytes);

  const descriptors = new Map<string, AttachmentEntry>();
  const perMessageIndex = new Map<string, number>();
  for (const row of attachmentRows) {
    const index = (perMessageIndex.get(row.messageId) ?? 0) + 1;
    perMessageIndex.set(row.messageId, index);
    descriptors.set(row.id, {
      id: row.id,
      messageId: row.messageId,
      path: attachmentPath(row.messageId, index, row.filename),
      filename: safeExportFilename(row.filename),
      contentType: row.contentType,
      size: row.size,
      sha256: row.sha256,
      scanStatus: row.scanStatus,
      scanDetail: row.scanDetail,
      included: row.scanStatus === "clean",
      detail: row.scanStatus === "clean" ? null : row.scanDetail ?? "Quarantined by attachment policy.",
      storageKey: row.storageKey,
    });
  }

  // Verify readable clean files and fill any missing legacy hash before the
  // manifest is written. Errors stay in the manifest rather than truncating it.
  for (const entry of descriptors.values()) {
    if (!entry.included) continue;
    try {
      const bytes = await attachmentContent(entry.id);
      entry.size = bytes.length;
      entry.sha256 = sha256(bytes);
    } catch (error) {
      entry.included = false;
      entry.detail = `Could not read attachment: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500);
      entry.sha256 = null;
    }
  }

  const attachmentsByMessage = new Map<string, AttachmentEntry[]>();
  for (const entry of descriptors.values()) {
    const list = attachmentsByMessage.get(entry.messageId) ?? [];
    list.push(entry);
    attachmentsByMessage.set(entry.messageId, list);
  }

  const contacts = new Map<string, { id: string; name: string; email: string }>();
  for (const conversation of conversations) {
    contacts.set(conversation.contact.id, {
      id: conversation.contact.id,
      name: [conversation.contact.firstName, conversation.contact.lastName].filter(Boolean).join(" ").trim(),
      email: conversation.contact.email,
    });
  }

  const messageExports: MessageExport[] = [];
  const messageFiles = new Map<string, Buffer>();
  let knownBytes = 0;
  for (const conversation of conversations) {
    for (const message of conversation.messages) {
      const messageAttachments = attachmentsByMessage.get(message.id) ?? [];
      const record: MessageExport = {
        id: message.id,
        conversationId: message.conversationId,
        direction: message.direction,
        kind: message.kind,
        body: message.body,
        authorName: message.authorName,
        authorId: message.authorId,
        subject: message.subject,
        fromEmail: message.fromEmail,
        toEmail: message.toEmail,
        ccEmails: message.ccEmails,
        bccEmails: message.bccEmails,
        htmlBody: message.htmlBody,
        inboundAuth: message.inboundAuth,
        spamScore: message.spamScore,
        spamStatus: message.spamStatus,
        spamDetail: message.spamDetail,
        externalId: message.externalId,
        status: message.status,
        seenAt: message.seenAt,
        imapUid: message.imapUid,
        imapFolder: message.imapFolder,
        legalHold: message.legalHold,
        createdAt: message.createdAt,
        attachments: messageAttachments,
      };
      messageExports.push(record);
      const bytes = jsonBytes(record);
      knownBytes += bytes.length;
      checkCap("size", knownBytes, limits.bytes);
      messageFiles.set(message.id, bytes);
    }
  }
  for (const entry of descriptors.values()) {
    if (entry.included) knownBytes += entry.size;
  }
  checkCap("size", knownBytes, limits.bytes);

  const conversationIndex = conversations.map((conversation) => ({
    id: conversation.id,
    subject: conversation.subject,
    channel: conversation.channel,
    status: conversation.status,
    contactId: conversation.contactId,
    contact: contacts.get(conversation.contact.id) ?? null,
    mailboxId: conversation.mailboxId,
    externalThreadId: conversation.externalThreadId,
    assigneeId: conversation.assigneeId,
    unread: conversation.unread,
    lastMessageAt: conversation.lastMessageAt,
    firstResponseAt: conversation.firstResponseAt,
    lastInboundAt: conversation.lastInboundAt,
    slaDueAt: conversation.slaDueAt,
    slaBreachedAt: conversation.slaBreachedAt,
    legalHold: conversation.legalHold,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    messageIds: conversation.messages.map((message) => message.id),
  }));
  const conversationBytes = jsonBytes(conversationIndex);
  const contactBytes = jsonBytes([...contacts.values()]);
  const messagesBytes = jsonBytes(messageExports);
  knownBytes += conversationBytes.length + contactBytes.length + messagesBytes.length;
  checkCap("size", knownBytes, limits.bytes);

  const exportedAt = new Date();
  const manifestBase = {
    format: "moonlight-mailbox-export",
    version: 1,
    exportedAt: exportedAt.toISOString(),
    mailbox: { id: mailbox.id, name: mailbox.name, email: mailbox.email },
    counts: {
      conversations: conversations.length,
      messages: messageExports.length,
      attachments: attachmentRows.length,
      attachmentBytes: [...descriptors.values()].filter((entry) => entry.included).reduce((sum, entry) => sum + entry.size, 0),
      contacts: contacts.size,
    },
    entries: [
      {
        kind: "conversations",
        path: "conversations.json",
        size: conversationBytes.length,
        sha256: sha256(conversationBytes),
      },
      {
        kind: "contacts",
        path: "contacts.json",
        size: contactBytes.length,
        sha256: sha256(contactBytes),
      },
      {
        kind: "messages",
        path: "messages.json",
        size: messagesBytes.length,
        sha256: sha256(messagesBytes),
      },
      ...messageExports.map((message) => {
        const bytes = messageFiles.get(message.id) as Buffer;
        return {
          kind: "message",
          id: message.id,
          conversationId: message.conversationId,
          path: `messages/${safePathId(message.id)}.json`,
          size: bytes.length,
          sha256: sha256(bytes),
        };
      }),
      ...[...descriptors.values()].map((entry) => ({
        kind: "attachment",
        id: entry.id,
        messageId: entry.messageId,
        path: entry.path,
        filename: entry.filename,
        contentType: entry.contentType,
        size: entry.size,
        sha256: entry.sha256,
        included: entry.included,
        scanStatus: entry.scanStatus,
        scanDetail: entry.scanDetail,
        detail: entry.detail,
      })),
    ],
  };
  const manifestBytes = jsonBytes(manifestBase);
  checkCap("size", knownBytes + manifestBytes.length, limits.bytes);

  const metadata: MailboxExportMetadata = {
    mailbox: manifestBase.mailbox,
    exportedAt: manifestBase.exportedAt,
    counts: manifestBase.counts,
    manifestSha256: sha256(manifestBytes),
    filename: exportArchiveName(mailbox.email, exportedAt),
  };

  const zipEntries: { name: string; data: Buffer }[] = [
    { name: "manifest.json", data: manifestBytes },
    { name: "conversations.json", data: conversationBytes },
    { name: "contacts.json", data: contactBytes },
    { name: "messages.json", data: messagesBytes },
  ];
  for (const message of messageExports) {
    zipEntries.push({
      name: `messages/${safePathId(message.id)}.json`,
      data: messageFiles.get(message.id) as Buffer,
    });
  }

  const attachmentEntries = [...descriptors.values()].filter((entry) => entry.included);
  const dos = dosDateTime(exportedAt);

  async function* chunks(): AsyncGenerator<Uint8Array> {
    const central: CentralRecord[] = [];
    let offset = 0;

    const write = function* (name: string, data: Buffer): Generator<Uint8Array> {
      const nameBytes = Buffer.from(name, "utf8");
      const crc = crc32(data);
      const header = localHeader({ name: nameBytes, crc, size: data.length, time: dos.time, date: dos.date });
      central.push({ name: nameBytes, crc, size: data.length, offset, time: dos.time, date: dos.date });
      offset += header.length + data.length;
      yield header;
      yield data;
    };

    for (const entry of zipEntries) {
      yield* write(entry.name, entry.data);
    }
    for (const entry of attachmentEntries) {
      let data: Buffer;
      try {
        data = await attachmentContent(entry.id);
        if (offset + data.length > limits.bytes) {
          throw new HttpError(413, "The mailbox export exceeds the size limit while streaming attachments.");
        }
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(409, `Attachment ${entry.filename} became unreadable during export.`);
      }
      yield* write(entry.path, data);
    }

    const centralOffset = offset;
    const directory = Buffer.concat(central.map(centralHeader));
    yield directory;
    yield endOfCentralDirectory({ count: central.length, size: directory.length, offset: centralOffset });
  }

  return { stream: streamFrom(chunks()), metadata };
}
