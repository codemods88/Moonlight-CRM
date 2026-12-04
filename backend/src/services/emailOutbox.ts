import { prisma, currentWorkspaceId } from "../lib/prisma";

export type QueuedEmail = {
  toEmail: string;
  subject: string;
  body: string;
  kind?: string;
  sequenceId?: string | null;
  contactId?: string | null;
  createdById?: string | null;
};

/**
 * Queues an email in the workspace outbox. Nothing in this application sends
 * mail; the outbox is the auditable record of what would have been sent.
 */
export async function queueEmail(input: QueuedEmail) {
  return prisma.emailOutbox.create({
    data: {
      workspaceId: currentWorkspaceId(),
      toEmail: input.toEmail,
      subject: input.subject,
      body: input.body,
      kind: input.kind ?? "sequence",
      sequenceId: input.sequenceId ?? null,
      contactId: input.contactId ?? null,
      createdById: input.createdById ?? null,
      status: "queued",
    },
  });
}
