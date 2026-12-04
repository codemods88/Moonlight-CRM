import { prisma, currentWorkspaceId } from "../lib/prisma";
import { maybeAutoSend } from "./mailboxSender";

export type QueuedEmail = {
  toEmail: string;
  subject: string;
  body: string;
  kind?: string;
  sequenceId?: string | null;
  contactId?: string | null;
  conversationId?: string | null;
  mailboxId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  createdById?: string | null;
  /** Stable caller-supplied key; repeated queueing returns the same row. */
  dedupeKey?: string | null;
};

/**
 * Queues an email and, when the workspace allows it, sends it through the
 * configured mailbox immediately. Approval mode leaves it queued for an admin.
 */
export async function queueEmail(input: QueuedEmail) {
  const requestedMailbox = input.mailboxId
    ? await prisma.mailbox.findFirst({ where: { id: input.mailboxId, enabled: true } })
    : null;
  const mailbox =
    requestedMailbox ??
    (await prisma.mailbox.findFirst({ where: { enabled: true, isDefault: true } })) ??
    (await prisma.mailbox.findFirst({ where: { enabled: true }, orderBy: { createdAt: "asc" } }));

  const data = {
    workspaceId: currentWorkspaceId(),
    mailboxId: mailbox?.id ?? null,
    conversationId: input.conversationId ?? null,
    toEmail: input.toEmail,
    subject: input.subject,
    body: input.body,
    kind: input.kind ?? "sequence",
    sequenceId: input.sequenceId ?? null,
    contactId: input.contactId ?? null,
    inReplyTo: input.inReplyTo ?? null,
    references: input.references ?? null,
    createdById: input.createdById ?? null,
    dedupeKey: input.dedupeKey ?? null,
    status: "queued",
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
