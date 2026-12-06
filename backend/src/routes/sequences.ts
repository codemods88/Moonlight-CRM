import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { audit } from "../services/recordWrite";
import { advanceDueSequence } from "../services/sequenceRunner";
import { runDueSequences } from "../services/sequenceScheduler";
import { enumValue, idList, optionalString, requiredString } from "../lib/validate";
import { entitlementGuard } from "../services/entitlements";

const sequences = new Hono();

sequences.use("/sequences", entitlementGuard("mail.operations"));
sequences.use("/sequences/*", entitlementGuard("mail.operations"));
sequences.use("/enrollments/*", entitlementGuard("mail.operations"));

const STEP_TYPES = ["automated_email", "manual_email", "call_task", "general_task"] as const;
const ENROLLMENT_STATUSES = ["active", "paused", "completed", "unenrolled"] as const;

function performance(enrollments: { status: string }[]) {
  const total = enrollments.length;
  const active = enrollments.filter((item) => item.status === "active").length;
  const completed = enrollments.filter((item) => item.status === "completed").length;
  return {
    total,
    active,
    completed,
    paused: enrollments.filter((item) => item.status === "paused").length,
    unenrolled: enrollments.filter((item) => item.status === "unenrolled").length,
    completionRate: total ? Math.round((completed / total) * 100) : 0,
  };
}

sequences.get("/sequences", async (c) => {
  try {
    await requireUser(c);
    const rows = await prisma.sequence.findMany({
      include: { steps: { orderBy: { order: "asc" } }, enrollments: { select: { status: true } } },
      orderBy: { createdAt: "asc" },
    });
    return c.json({
      sequences: rows.map((row) => ({
        ...row,
        enrollments: undefined,
        stepCount: row.steps.length,
        performance: performance(row.enrollments),
      })),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.get("/sequences/:id", async (c) => {
  try {
    await requireUser(c);
    const sequence = await prisma.sequence.findUnique({
      where: { id: c.req.param("id") },
      include: {
        steps: { orderBy: { order: "asc" } },
        enrollments: {
          include: { contact: { select: { id: true, firstName: true, lastName: true, email: true, lifecycleStage: true } } },
          orderBy: { enrolledAt: "desc" },
        },
      },
    });
    if (!sequence) return jsonError(c, 404, "That sequence could not be found.");
    return c.json({ sequence: { ...sequence, performance: performance(sequence.enrollments) } });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const created = await prisma.sequence.create({
      data: {
        name: requiredString(body.name, "Sequence name", 140),
        description: optionalString(body.description, "Description", 500),
        status: "paused",
        ownerId: user.id,
        settings: JSON.stringify({ sendWindow: "9:00–17:00 PT", timezone: "America/Los_Angeles" }),
      },
    });
    await audit(user.id, "sequence.created", "sequence", created.id, `Created sequence ${created.name}`);
    return c.json({ sequence: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.patch("/sequences/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.sequence.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That sequence could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.SequenceUpdateInput = {};
    if (body.name !== undefined) data.name = requiredString(body.name, "Sequence name", 140);
    if (body.description !== undefined) data.description = optionalString(body.description, "Description", 500);
    if (body.status !== undefined) data.status = enumValue(body.status, ["active", "paused"] as const, "Status");
    if (body.settings !== undefined) data.settings = JSON.stringify(body.settings ?? {});
    const updated = await prisma.sequence.update({ where: { id: existing.id }, data });
    await audit(user.id, "sequence.updated", "sequence", existing.id, `Updated sequence ${updated.name}`);
    return c.json({ sequence: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.delete("/sequences/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.sequence.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That sequence could not be found.");
    await prisma.sequence.delete({ where: { id: existing.id } });
    await audit(user.id, "sequence.deleted", "sequence", existing.id, `Deleted sequence ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences/:id/clone", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.sequence.findUnique({
      where: { id: c.req.param("id") },
      include: { steps: { orderBy: { order: "asc" } } },
    });
    if (!existing) return jsonError(c, 404, "That sequence could not be found.");
    const clone = await prisma.sequence.create({
      data: {
        name: `${existing.name} copy`.slice(0, 140),
        description: existing.description,
        status: "paused",
        ownerId: user.id,
        settings: existing.settings,
        steps: {
          create: existing.steps.map((step) => ({
            order: step.order,
            type: step.type,
            subject: step.subject,
            body: step.body,
            delayDays: step.delayDays,
            taskTitle: step.taskTitle,
            taskType: step.taskType,
            notes: step.notes,
          })),
        },
      },
    });
    await audit(user.id, "sequence.cloned", "sequence", clone.id, `Cloned sequence ${existing.name}`);
    return c.json({ sequence: clone }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences/:id/steps", async (c) => {
  try {
    const { user } = await requireUser(c);
    const sequence = await prisma.sequence.findUnique({ where: { id: c.req.param("id") }, include: { steps: true } });
    if (!sequence) return jsonError(c, 404, "That sequence could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const step = await prisma.sequenceStep.create({
      data: {
        sequenceId: sequence.id,
        order: sequence.steps.length + 1,
        type: enumValue(body.type ?? "automated_email", STEP_TYPES, "Step type"),
        subject: optionalString(body.subject, "Subject", 300),
        body: optionalString(body.body, "Body", 10000),
        delayDays: Math.max(0, Number(body.delayDays ?? 0) || 0),
        taskTitle: optionalString(body.taskTitle, "Task title", 200),
        taskType: optionalString(body.taskType, "Task type", 40),
        notes: optionalString(body.notes, "Notes", 2000),
      },
    });
    await audit(user.id, "sequence.step_added", "sequence", sequence.id, `Added a step to ${sequence.name}`);
    return c.json({ step }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.patch("/sequences/:sequenceId/steps/:stepId", async (c) => {
  try {
    const { user } = await requireUser(c);
    const step = await prisma.sequenceStep.findFirst({
      where: { id: c.req.param("stepId"), sequenceId: c.req.param("sequenceId") },
    });
    if (!step) return jsonError(c, 404, "That step could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.SequenceStepUpdateInput = {};
    if (body.subject !== undefined) data.subject = optionalString(body.subject, "Subject", 300);
    if (body.body !== undefined) data.body = optionalString(body.body, "Body", 10000);
    if (body.delayDays !== undefined) data.delayDays = Math.max(0, Number(body.delayDays) || 0);
    if (body.taskTitle !== undefined) data.taskTitle = optionalString(body.taskTitle, "Task title", 200);
    if (body.notes !== undefined) data.notes = optionalString(body.notes, "Notes", 2000);
    if (body.type !== undefined) data.type = enumValue(body.type, STEP_TYPES, "Step type");
    const updated = await prisma.sequenceStep.update({ where: { id: step.id }, data });
    await audit(user.id, "sequence.step_updated", "sequence", step.sequenceId, `Updated a sequence step`);
    return c.json({ step: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.delete("/sequences/:sequenceId/steps/:stepId", async (c) => {
  try {
    const { user } = await requireUser(c);
    const step = await prisma.sequenceStep.findFirst({
      where: { id: c.req.param("stepId"), sequenceId: c.req.param("sequenceId") },
    });
    if (!step) return jsonError(c, 404, "That step could not be found.");
    await prisma.sequenceStep.delete({ where: { id: step.id } });
    await audit(user.id, "sequence.step_removed", "sequence", step.sequenceId, "Removed a sequence step");
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences/:id/enroll", async (c) => {
  try {
    const { user } = await requireUser(c);
    const sequence = await prisma.sequence.findUnique({ where: { id: c.req.param("id") } });
    if (!sequence) return jsonError(c, 404, "That sequence could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const contactIds = idList(body.contactIds ?? body.ids);
    const scopedContacts = await prisma.contact.findMany({
      where: { id: { in: contactIds }, deletedAt: null },
      select: { id: true },
    });
    if (scopedContacts.length !== contactIds.length) {
      return jsonError(c, 400, "One or more contacts no longer exist in this workspace.");
    }
    let created = 0;
    for (const contactId of scopedContacts.map((contact) => contact.id)) {
      const existing = await prisma.enrollment.findUnique({
        where: { sequenceId_contactId: { sequenceId: sequence.id, contactId } },
      });
      if (existing) continue;
      await prisma.enrollment.create({
        data: { sequenceId: sequence.id, contactId, status: "active", currentStep: 1, enrolledAt: new Date() },
      });
      created += 1;
    }
    await audit(user.id, "sequence.enrolled", "sequence", sequence.id, `Enrolled ${created} contacts in ${sequence.name}`);
    return c.json({ created });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences/run-due", async (c) => {
  try {
    const { user } = await requireUser(c);
    return c.json(await runDueSequences(user.id));
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.post("/sequences/:id/advance", async (c) => {
  try {
    const { user } = await requireUser(c);
    const sequence = await prisma.sequence.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, name: true, status: true },
    });
    if (!sequence) return jsonError(c, 404, "That sequence could not be found.");
    if (sequence.status !== "active") {
      return jsonError(c, 400, "Activate this sequence before processing its due steps.");
    }
    const result = await advanceDueSequence(sequence.id, user.id);
    return c.json(result ?? { advanced: 0, completed: 0, enrollments: 0 });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

sequences.patch("/enrollments/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.enrollment.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That enrollment could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const status = enumValue(body.status, ENROLLMENT_STATUSES, "Enrollment status");
    const updated = await prisma.enrollment.update({
      where: { id: existing.id },
      data: { status, userModified: true, lastActivityAt: new Date() },
    });
    await audit(user.id, "enrollment.updated", "enrollment", existing.id, `Enrollment marked ${status}`);
    return c.json({ enrollment: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default sequences;
