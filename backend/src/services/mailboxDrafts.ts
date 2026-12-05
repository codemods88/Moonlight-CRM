import crypto from "node:crypto";
import nodemailer from "nodemailer";
import type { ImapFlow } from "imapflow";
import { prisma } from "../lib/prisma";
import type { MailboxConnection } from "../lib/mailClient";
import { readAttachmentBytes } from "./attachmentStore";

type DraftMailbox = Pick<
  MailboxConnection,
  "id" | "workspaceId" | "email" | "fromName" | "replyTo" | "imapHost" | "imapPort" | "imapSecure"
> & { draftsFolder: string };

export type DraftAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
  scanStatus?: string;
};

export type DraftRecord = {
  id: string;
  workspaceId: string;
  mailboxId: string | null;
  toEmail: string;
  ccEmails: string | null;
  bccEmails: string | null;
  subject: string;
  body: string;
  htmlBody: string | null;
  fromEmail: string | null;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string | null;
  createdAt: Date;
};

/** Minimal IMAP surface so tests and sync can supply a connected client. */
export type DraftClient = Pick<ImapFlow, "append" | "list" | "messageDelete"> &
  Partial<Pick<ImapFlow, "connect" | "logout" | "getMailboxLock">>;

export type DraftPushOptions = {
  limit?: number;
  buildRaw?: typeof buildDraftRaw;
  discoverFolder?: (client: DraftClient, mailbox: DraftMailbox) => Promise<string>;
  now?: () => Date;
};

export type DraftPushResult = { pushed: number; skipped: number; errors: number };

function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, " ").slice(0, 998);
}

function jsonList(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed
          .map((entry) => String(entry).trim())
          .filter(Boolean)
          .slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

export function draftMessageId(mailboxEmail: string): string {
  const domain = mailboxEmail.split("@")[1] || "moonlight.local";
  return `<${crypto.randomUUID()}@${domain}>`;
}

/**
 * Produces the RFC822 draft that is appended to the IMAP Drafts folder.
 * Quarantined attachments are metadata-only in the CRM, so they are skipped
 * instead of blocking the rest of the draft from appearing on the mail server.
 */
export async function buildDraftRaw(
  mailbox: DraftMailbox,
  draft: DraftRecord,
  attachments: DraftAttachment[],
): Promise<Buffer> {
  const clean = attachments.filter((attachment) => attachment.scanStatus !== "quarantined");
  const messageId = headerSafe(draft.rfcMessageId || draftMessageId(mailbox.email));
  const transport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "unix",
  });
  try {
    const info = await transport.sendMail({
      from: { name: headerSafe(mailbox.fromName), address: draft.fromEmail || mailbox.email },
      replyTo: mailbox.replyTo ? headerSafe(mailbox.replyTo) : undefined,
      to: draft.toEmail ? headerSafe(draft.toEmail) : undefined,
      ...(jsonList(draft.ccEmails).length
        ? { cc: jsonList(draft.ccEmails).map(headerSafe).join(", ") }
        : {}),
      ...(jsonList(draft.bccEmails).length
        ? { bcc: jsonList(draft.bccEmails).map(headerSafe).join(", ") }
        : {}),
      subject: headerSafe(draft.subject),
      text: draft.body,
      ...(draft.htmlBody ? { html: draft.htmlBody } : {}),
      messageId,
      inReplyTo: draft.inReplyTo ? headerSafe(draft.inReplyTo) : undefined,
      references: draft.references ? headerSafe(draft.references) : undefined,
      ...(clean.length
        ? {
            attachments: clean.map((attachment) => ({
              filename: headerSafe(attachment.filename),
              content: attachment.content,
              contentType: headerSafe(attachment.contentType),
            })),
          }
        : {}),
      headers: { "X-Moonlight-Draft": "1" },
    });
    const raw = info.message;
    if (Buffer.isBuffer(raw)) return raw;
    if (raw instanceof Uint8Array) return Buffer.from(raw);
    return Buffer.from(String(raw), "utf8");
  } finally {
    transport.close();
  }
}

async function discoverDraftsFolder(client: DraftClient, mailbox: DraftMailbox): Promise<string> {
  const fallback = mailbox.draftsFolder || "Drafts";
  try {
    const folders = await client.list();
    const match = (folders ?? []).find((folder) => {
      const uses = Array.isArray(folder.specialUse)
        ? folder.specialUse.map((value) => String(value))
        : [String(folder.specialUse ?? "")];
      return uses.includes("\\Drafts");
    });
    return match?.path ?? fallback;
  } catch {
    return fallback;
  }
}

function importedExternalDraft(row: { dedupeKey: string | null; imapDraftSyncedAt: Date | null }): boolean {
  return Boolean(row.dedupeKey?.startsWith("imap-draft:") && !row.imapDraftSyncedAt);
}

/**
 * Pushes CRM drafts to the mailbox's Drafts folder. It is deliberately called
 * from sync with an existing connection: the mail server remains the system of
 * record for draft presence, while the CRM keeps the editable copy.
 */
export async function pushPendingDrafts(
  mailbox: DraftMailbox,
  client: DraftClient | null,
  options: DraftPushOptions = {},
): Promise<DraftPushResult> {
  const result: DraftPushResult = { pushed: 0, skipped: 0, errors: 0 };
  const candidates = await prisma.emailOutbox.findMany({
    where: { workspaceId: mailbox.workspaceId, mailboxId: mailbox.id, status: "draft" },
    orderBy: { createdAt: "asc" },
    take: 200,
    select: {
      id: true,
      workspaceId: true,
      mailboxId: true,
      toEmail: true,
      ccEmails: true,
      bccEmails: true,
      subject: true,
      body: true,
      htmlBody: true,
      fromEmail: true,
      rfcMessageId: true,
      inReplyTo: true,
      references: true,
      createdAt: true,
      updatedAt: true,
      dedupeKey: true,
      imapDraftUid: true,
      imapDraftFolder: true,
      imapDraftUidValidity: true,
      imapDraftSyncedAt: true,
      attachments: {
        select: { id: true, filename: true, contentType: true, scanStatus: true },
      },
    },
  });
  // Only drafts that were never pushed or changed since the last push are
  // reconciled. Imported drafts are marked during import, so an unedited copy
  // is never echoed back to the server that owns it.
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const pending = candidates.filter(
    (row) => !row.imapDraftSyncedAt || row.updatedAt.getTime() > row.imapDraftSyncedAt.getTime(),
  );
  if (!pending.length) return result;

  const ownedClient = !client;
  let active = client;
  try {
    if (!active) {
      const { imapClient } = await import("../lib/mailClient");
      const { assertSafeMailHost } = await import("../lib/mailboxValidation");
      await assertSafeMailHost(mailbox.imapHost);
      active = (await imapClient(mailbox as unknown as MailboxConnection)) as DraftClient;
      await active.connect?.();
    }
    const folder = await (options.discoverFolder ?? discoverDraftsFolder)(active, mailbox);
    const rawBuilder = options.buildRaw ?? buildDraftRaw;
    const now = options.now ?? (() => new Date());
    let processed = 0;

    for (const row of pending) {
      if (importedExternalDraft(row)) {
        // This draft already exists on the server; importDraft created the
        // CRM copy. Mark it as reconciled without appending a duplicate.
        if (!row.imapDraftSyncedAt) {
          await prisma.emailOutbox.update({
            where: { id: row.id },
            data: {
              imapDraftFolder: folder,
              imapDraftSyncedAt: row.updatedAt,
              updatedAt: row.updatedAt,
            },
          });
        }
        result.skipped += 1;
        continue;
      }
      if (processed >= limit) break;
      processed += 1;
      try {

        const attachments: DraftAttachment[] = [];
        for (const attachment of row.attachments) {
          if (attachment.scanStatus === "quarantined") continue;
          const full = await prisma.emailOutboxAttachment.findUnique({
            where: { id: attachment.id },
            select: { content: true, storageKey: true },
          });
          if (!full) continue;
          attachments.push({
            filename: attachment.filename,
            contentType: attachment.contentType,
            content: await readAttachmentBytes(full),
            scanStatus: attachment.scanStatus,
          });
        }

        const messageId = row.rfcMessageId || draftMessageId(mailbox.email);
        const raw = await rawBuilder(
          mailbox,
          { ...row, rfcMessageId: messageId },
          attachments,
        );
        const appended = await active.append(folder, raw, ["\\Draft"], row.createdAt);
        if (!appended) throw new Error("The mail server refused to append the draft.");

        const uidValidity = appended.uidValidity != null ? String(appended.uidValidity) : null;
        const replaceUid =
          appended.uid &&
          row.imapDraftUid &&
          row.imapDraftFolder === folder &&
          row.imapDraftUidValidity === uidValidity;
        if (replaceUid && active.getMailboxLock && active.messageDelete) {
          try {
            const lock = await active.getMailboxLock(folder);
            try {
              await active.messageDelete({ uid: String(row.imapDraftUid) }, { uid: true });
            } finally {
              lock.release();
            }
          } catch (error) {
            console.error(
              "[mailbox-drafts]",
              mailbox.id,
              "could not remove the replaced draft",
              error instanceof Error ? error.message : error,
            );
          }
        }

        // Keep updatedAt equal to the sync marker. Letting @updatedAt move it
        // forward here would make every draft look edited on the next sync.
        const syncedAt = now();
        await prisma.emailOutbox.update({
          where: { id: row.id },
          data: {
            rfcMessageId: messageId,
            imapDraftUid: appended.uid ?? null,
            imapDraftFolder: folder,
            imapDraftUidValidity: uidValidity,
            imapDraftSyncedAt: syncedAt,
            updatedAt: syncedAt,
          },
        });
        result.pushed += 1;
      } catch (error) {
        result.errors += 1;
        console.error(
          "[mailbox-drafts]",
          mailbox.id,
          row.id,
          error instanceof Error ? error.message.slice(0, 500) : error,
        );
      }
    }
  } finally {
    if (ownedClient && active) await active.logout?.().catch(() => undefined);
  }
  return result;
}
