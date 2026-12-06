import { currentWorkspaceId, prisma } from "../lib/prisma";
import { audit } from "./recordWrite";
import { createActivity } from "./activity";
import { queueEmail } from "./emailOutbox";
import { resolveSendableMailbox } from "../lib/mailboxAccess";
import { hasEntitlement } from "./entitlements";

const DAY_MS = 86400000;

export type SequenceAdvanceResult = {
  advanced: number;
  completed: number;
  enrollments: number;
};

function activityType(stepType: string): string {
  if (stepType.includes("email")) return "email";
  if (stepType === "call_task") return "call";
  return "task";
}

function taskType(stepType: string): "Call" | "Email" | "To-do" {
  if (stepType === "call_task") return "Call";
  if (stepType === "manual_email") return "Email";
  return "To-do";
}

function taskTitle(
  step: { taskTitle: string | null; subject: string | null; order: number },
  sequenceName: string,
): string {
  return step.taskTitle ?? step.subject ?? `${sequenceName} step ${step.order}`;
}

/**
 * Advances due enrollments by at most one step per call.
 *
 * A step is due once `delayDays` have elapsed since the enrollment's last
 * activity (or its enrollment date for the first step). Email steps are queued
 * (and may be delivered by a configured mailbox); task steps are written to the
 * contact timeline. Enrollments on inactive sequences are ignored by the route,
 * not here.
 */
export async function advanceDueSequence(
  sequenceId: string,
  actorId: string,
  now = new Date(),
): Promise<SequenceAdvanceResult | null> {
  if (!(await hasEntitlement(currentWorkspaceId(), "mail.operations"))) return null;
  const sequence = await prisma.sequence.findUnique({
    where: { id: sequenceId },
    include: {
      steps: { orderBy: { order: "asc" } },
      enrollments: {
        where: { status: "active" },
        include: {
          contact: {
            select: { id: true, firstName: true, lastName: true, email: true, companyId: true },
          },
        },
      },
    },
  });
  if (!sequence) return null;

  const run = await prisma.sequenceRun.create({
    data: { workspaceId: currentWorkspaceId(), sequenceId: sequence.id },
  });

  try {
  const lastOrder = sequence.steps.at(-1)?.order ?? 0;
  let advanced = 0;
  let completed = 0;

  for (const enrollment of sequence.enrollments) {
    const step = sequence.steps.find((item) => item.order === enrollment.currentStep);
    if (!step) {
      // The enrollment has already passed the final step; tidy its status.
      if (enrollment.currentStep > lastOrder) {
        await prisma.enrollment.update({
          where: { id: enrollment.id },
          data: { status: "completed", userModified: true },
        });
        completed += 1;
      }
      continue;
    }

    const base = enrollment.lastActivityAt ?? enrollment.enrolledAt;
    const dueAt = new Date(base.getTime() + Math.max(0, step.delayDays) * DAY_MS);
    if (now.getTime() < dueAt.getTime()) continue;

    const name = `${enrollment.contact.firstName} ${enrollment.contact.lastName}`.trim();
    const isTaskStep = step.type !== "automated_email";
    const title = step.subject ?? step.taskTitle ?? `Sequence step ${step.order}: ${sequence.name}`;

    let delivery = "task";
    if (step.type === "automated_email") {
      // When the workspace has mailboxes, the owner must be able to send from
      // one of them. This prevents automation from bypassing mailbox access.
      const mailboxCount = await prisma.mailbox.count({ where: { enabled: true } });
      const owner =
        mailboxCount && sequence.ownerId
          ? await prisma.user.findUnique({ where: { id: sequence.ownerId }, select: { id: true, role: true } })
          : null;
      const mailbox = owner ? await resolveSendableMailbox(owner) : null;
      if (mailboxCount && !mailbox) {
        throw new Error(`Mailbox access is required before this sequence can send as ${sequence.name}.`);
      }
      const queued = await queueEmail({
        toEmail: enrollment.contact.email,
        subject: title,
        body: step.body ?? step.notes ?? `Sequence email for ${name}.`,
        kind: "sequence",
        sequenceId: sequence.id,
        mailboxId: mailbox?.id ?? null,
        contactId: enrollment.contactId,
        createdById: sequence.ownerId,
        dedupeKey: `sequence-step:${sequence.id}:${enrollment.id}:${step.id}`,
      });
      if (queued.status === "blocked") {
        // A suppressed or bounced address must not keep receiving steps.
        await prisma.enrollment.update({
          where: { id: enrollment.id },
          data: { status: "unenrolled", userModified: true },
        });
        continue;
      }
      delivery = queued.status;
    }

    await createActivity({
      type: activityType(step.type),
      title,
      body: step.body ?? step.notes ?? `Sequence step for ${name}.`,
      subject: step.subject,
      direction: step.type.includes("email") ? "outbound" : null,
      occurredAt: now,
      ownerId: sequence.ownerId,
      meta: { sequenceId: sequence.id, stepId: step.id, stepOrder: step.order, delivery },
      associations: [{ recordType: "contact", recordId: enrollment.contactId }],
    });

    if (isTaskStep) {
      await prisma.task.create({
        data: {
          title: taskTitle(step, sequence.name),
          status: "open",
          dueDate: now,
          dueTime: "09:00",
          type: taskType(step.type),
          priority: "Medium",
          assigneeId: sequence.ownerId,
          contactId: enrollment.contactId,
          companyId: enrollment.contact.companyId,
          notes: step.notes ?? `Created by sequence “${sequence.name}”, step ${step.order}.`,
        },
      });
    }

    const isFinalStep = step.order === lastOrder;
    await prisma.enrollment.update({
      where: { id: enrollment.id },
      data: {
        currentStep: step.order + 1,
        status: isFinalStep ? "completed" : "active",
        lastActivityAt: now,
        userModified: true,
      },
    });
    advanced += 1;
    if (isFinalStep) completed += 1;
  }

  if (advanced > 0) {
    await audit(
      actorId,
      "sequence.steps_processed",
      "sequence",
      sequence.id,
      `Processed ${advanced} due step(s) for ${sequence.name}`,
      { sequenceId: sequence.id, advanced, completed },
    );
  }

  await prisma.sequenceRun.update({
    where: { id: run.id },
    data: { finishedAt: new Date(), advanced, completed, status: "success" },
  });
  return { advanced, completed, enrollments: advanced };
  } catch (error) {
    await prisma.sequenceRun.update({
      where: { id: run.id },
      data: {
        finishedAt: new Date(),
        status: "failed",
        error: error instanceof Error ? error.message : "Unknown error",
      },
    });
    throw error;
  }
}
