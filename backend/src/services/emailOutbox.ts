import { prisma, currentWorkspaceId } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { checkDlp, findSuppressedRecipient } from "./mailboxPolicy";
import { maybeAutoSend } from "./mailboxSender";

export type QueuedEmail = {
  toEmail: string;
  ccEmails?: string[];
  bccEmails?: string[];
  subject: string;
  body: string;
  htmlBody?: string | null;
  fromEmail?: string | null;
  kind?: string;
  status?: "queued" | "draft";
  sequenceId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  mailboxId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  createdById?: string | null;
  attachmentIds?: string[];
  /** Stable caller-supplied key; repeated queueing returns the same row. */
  dedupeKey?: string | null;
};

/** From addresses may only be the mailbox itself or one of its configured aliases. */
export function assertSendableFrom(mailbox: { email: string; aliases: string | null }, fromEmail?: string | null) {
  if (!fromEmail) return null;
  const value = fromEmail.trim().toLowerCase();
  if (value === mailbox.email.toLowerCase()) return mailbox.email;
  let aliases: string[] = [];
  try {
    const parsed = mailbox.aliases ? (JSON.parse(mailbox.aliases) as unknown) : [];
    if (Array.isArray(parsed)) aliases = parsed.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
  } catch {
    aliases = [];
  }
  if (!aliases.includes(value)) {
    throw new HttpError(400, "Choose the mailbox address or one of its verified aliases as the sender.");
  }
  return value;
}

/**
 * Queues an email and, when the workspace allows it, sends it through the
 * configured mailbox immediately. Approval mode leaves it queued for an admin.
 * Suppressed addresses and blocked DLP matches are recorded as blocked rows so
 * the caller can explain why nothing was delivered.
 */
export async function queueEmail(input: QueuedEmail) {
  const workspaceId = currentWorkspaceId();
  const requestedMailbox = input.mailboxId
    ? await prisma.mailbox.findFirst({ where: { id: input.mailboxId, enabled: true } })
    : null;
  const mailbox =
    requestedMailbox ??
    (await prisma.mailbox.findFirst({ where: { enabled: true, isDefault: true } })) ??
    (await prisma.mailbox.findFirst({ where: { enabled: true }, orderBy: { createdAt: "asc" } }));

  const fromEmail = mailbox ? assertSendableFrom(mailbox, input.fromEmail) : null;
  // Drafts are never delivered, so policy checks wait until someone sends them.
  const isDraft = input.status === "draft";
  // Sequence mail is marketing; replies and manual mail must still reach an
  // address that only opted out of marketing.
  const purpose = (input.kind ?? "sequence") === "sequence" ? "marketing" as const : "transactional" as const;
  const suppression = isDraft
    ? null
    : await findSuppressedRecipient(
        workspaceId,
        [input.toEmail, ...(input.ccEmails ?? []), ...(input.bccEmails ?? [])],
        purpose,
      );
  const dlp =
    suppression || isDraft
      ? null
      : await checkDlp(workspaceId, `${input.subject}\n${input.body}\n${input.htmlBody ?? ""}`);
  const blockedReason = suppression
    ? `Suppressed address (${suppression.reason}).`
    : dlp && dlp.rule.action === "block"
      ? `Blocked by data-loss rule: ${dlp.rule.label}.`
      : null;
  const status = blockedReason ? "blocked" : (input.status ?? "queued");

  const data = {
    workspaceId,
    mailboxId: mailbox?.id ?? null,
    conversationId: input.conversationId ?? null,
    toEmail: input.toEmail,
    ccEmails: input.ccEmails?.length ? JSON.stringify(input.ccEmails) : null,
    bccEmails: input.bccEmails?.length ? JSON.stringify(input.bccEmails) : null,
    subject: input.subject,
    body: input.body,
    htmlBody: input.htmlBody ?? null,
    fromEmail,
    kind: input.kind ?? "sequence",
    sequenceId: input.sequenceId ?? null,
    contactId: input.contactId ?? null,
    inReplyTo: input.inReplyTo ?? null,
    references: input.references ?? null,
    createdById: input.createdById ?? null,
    dedupeKey: input.dedupeKey ?? null,
    status,
    blockedReason,
    ...(blockedReason ? { failureType: "permanent", error: blockedReason } : {}),
  };

  // A dedupe key makes retries and duplicate requests return the existing row
  // instead of creating a second message with a different RFC Message-Id.
  const created = input.dedupeKey
    ? await prisma.emailOutbox.upsert({
        where: { dedupeKey: input.dedupeKey },
        create: data,
        update: {},
      })
    : await prisma.emailOutbox.create({ data });
  // dedupeKey is unique across the table, so a collision from another tenant
  // must never hand that workspace's row back to this caller.
  if (created.workspaceId !== workspaceId) {
    throw new HttpError(409, "That idempotency key is already in use. Retry with a new key.");
  }

  if (input.attachmentIds?.length) {
    await prisma.emailOutboxAttachment.updateMany({
      where: { id: { in: input.attachmentIds }, workspaceId, outboxId: null },
      data: { outboxId: created.id },
    });
  }

  try {
    // Duplicate queueing must not turn a permanent failure into an automatic
    // retry. A queued row with zero attempts is either new or still unsent.
    if (created.status === "queued" && created.attempts === 0) {
      await maybeAutoSend(created.id, created.mailboxId);
    }
  } catch {
    // The failed status and error are persisted by sendOutboxEmail; callers can
    // inspect the outbox without failing the CRM action that queued the mail.
  }
  return (await prisma.emailOutbox.findUnique({ where: { id: created.id } })) ?? created;
}
