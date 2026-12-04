import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { createActivity, dedupe, getTimeline, isRecordType, type AssociationInput } from "../services/activity";
import { enumValue, optionalString, requiredString } from "../lib/validate";
import { audit, ensureUser } from "../services/recordWrite";

const activities = new Hono();

const ACTIVITY_TYPES = ["note", "email", "call", "meeting", "task"] as const;

async function associationsForRecord(recordType: string, recordId: string): Promise<AssociationInput[]> {
  const out: AssociationInput[] = [];
  if (recordType === "contact") {
    const contact = await prisma.contact.findFirst({
      where: { id: recordId, deletedAt: null },
      select: { id: true, companyId: true },
    });
    if (contact) {
      out.push({ recordType: "contact", recordId: contact.id });
      if (contact.companyId) out.push({ recordType: "company", recordId: contact.companyId });
    }
  } else if (recordType === "company") {
    const company = await prisma.company.findFirst({ where: { id: recordId, deletedAt: null }, select: { id: true } });
    if (company) out.push({ recordType: "company", recordId: company.id });
  } else if (recordType === "deal") {
    const deal = await prisma.deal.findFirst({
      where: { id: recordId, deletedAt: null },
      select: { id: true, primaryContactId: true, companyId: true },
    });
    if (deal) {
      out.push({ recordType: "deal", recordId: deal.id });
      out.push({ recordType: "contact", recordId: deal.primaryContactId });
      if (deal.companyId) out.push({ recordType: "company", recordId: deal.companyId });
    }
  } else if (recordType === "ticket") {
    const ticket = await prisma.ticket.findFirst({
      where: { id: recordId, deletedAt: null },
      select: { id: true, primaryContactId: true, companyId: true },
    });
    if (ticket) {
      out.push({ recordType: "ticket", recordId: ticket.id });
      if (ticket.primaryContactId) out.push({ recordType: "contact", recordId: ticket.primaryContactId });
      if (ticket.companyId) out.push({ recordType: "company", recordId: ticket.companyId });
    }
  }
  return out;
}

activities.get("/activities", async (c) => {
  try {
    await requireUser(c);
    const recordType = c.req.query("recordType") ?? "contact";
    const recordId = c.req.query("recordId");
    if (!recordId || !isRecordType(recordType)) return jsonError(c, 400, "Choose a record to load activities for.");
    const rows = await getTimeline({
      recordType,
      recordId,
      search: c.req.query("q") || undefined,
      type: c.req.query("type") || undefined,
    });
    return c.json({ activities: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

activities.post("/activities", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const type = enumValue(body.type, ACTIVITY_TYPES, "Activity type");
    const recordType = requiredString(body.recordType, "Record type", 20);
    const recordId = requiredString(body.recordId, "Record", 80);
    if (!isRecordType(recordType)) return jsonError(c, 400, "Unsupported record type.");

    const derived = await associationsForRecord(recordType, recordId);
    if (!derived.length) return jsonError(c, 404, "That record could not be found.");
    const extra: AssociationInput[] = Array.isArray(body.associations)
      ? body.associations
          .filter((item: unknown) => item && typeof item === "object")
          .map((item: { recordType?: string; recordId?: string }) => ({
            recordType: item.recordType as AssociationInput["recordType"],
            recordId: String(item.recordId ?? ""),
          }))
          .filter((item: AssociationInput) => isRecordType(item.recordType))
      : [];

    const occurredAtRaw = body.occurredAt ? new Date(String(body.occurredAt)) : new Date();
    const occurredAt = Number.isNaN(occurredAtRaw.getTime()) ? new Date() : occurredAtRaw;
    const title = requiredString(body.title ?? body.subject ?? "Activity", "Title", 200);

    let activityId = "";
    if (type === "task") {
      const assigneeId = await ensureUser(
        typeof body.task?.assigneeId === "string" ? body.task.assigneeId : user.id,
      );
      const dueDateRaw = body.task?.dueDate ?? body.dueDate;
      const dueDate = dueDateRaw ? new Date(String(dueDateRaw)) : new Date(Date.now() + 3 * 86400000);
      const task = await prisma.task.create({
        data: {
          title,
          dueDate: Number.isNaN(dueDate.getTime()) ? new Date() : dueDate,
          dueTime: optionalString(body.task?.dueTime ?? body.dueTime, "Time", 10) ?? "09:00",
          type: enumValue(body.task?.type ?? body.taskType ?? "To-do", ["Call", "Email", "To-do"] as const, "Task type"),
          priority: enumValue(body.task?.priority ?? body.priority ?? "Medium", ["High", "Medium", "Low"] as const, "Priority"),
          assigneeId,
          queueId: typeof body.task?.queueId === "string" && body.task.queueId ? body.task.queueId : null,
          contactId: derived.find((item) => item.recordType === "contact")?.recordId ?? null,
          companyId: derived.find((item) => item.recordType === "company")?.recordId ?? null,
          notes: optionalString(body.body ?? body.notes, "Notes", 2000),
          status: "open",
        },
      });
      const activity = await createActivity({
        type: "task",
        title: `Task created: ${task.title}`,
        body: optionalString(body.body ?? body.notes, "Notes", 2000) ?? `Due ${task.dueDate.toISOString().slice(0, 10)}.`,
        ownerId: user.id,
        associations: dedupe([...derived, ...extra]),
      });
      activityId = activity.id;
    } else {
      const meta: Record<string, unknown> = {};
      if (type === "email") {
        meta.to = optionalString(body.to, "To", 500);
        meta.cc = optionalString(body.cc, "Cc", 500);
        meta.bcc = optionalString(body.bcc, "Bcc", 500);
        meta.delivery = "logged-only";
      }
      if (type === "call") {
        meta.direction = body.direction === "inbound" ? "inbound" : "outbound";
      }
      if (type === "meeting") {
        meta.attendees = optionalString(body.attendees, "Attendees", 1000);
        meta.location = optionalString(body.location, "Location", 300);
      }
      const activity = await createActivity({
        type,
        title,
        body: optionalString(body.body, "Body", 20000),
        subject: type === "email" ? optionalString(body.subject ?? title, "Subject", 300) : null,
        direction:
          type === "email" ? "outbound" : type === "call" && body.direction === "inbound" ? "inbound" : type === "call" ? "outbound" : null,
        outcome: optionalString(body.outcome, "Outcome", 80),
        duration: body.duration !== undefined && body.duration !== "" ? Math.max(0, Number(body.duration)) : null,
        occurredAt,
        ownerId: user.id,
        meta,
        associations: dedupe([...derived, ...extra]),
      });
      activityId = activity.id;

      if (type === "email" && body.followUpTask) {
        const due = new Date(String(body.followUpTask.dueDate ?? Date.now() + 3 * 86400000));
        await prisma.task.create({
          data: {
            title: `Follow up: ${title}`.slice(0, 200),
            dueDate: Number.isNaN(due.getTime()) ? new Date(Date.now() + 3 * 86400000) : due,
            dueTime: "09:00",
            type: "Email",
            priority: "Medium",
            assigneeId: user.id,
            contactId: derived.find((item) => item.recordType === "contact")?.recordId ?? null,
            companyId: derived.find((item) => item.recordType === "company")?.recordId ?? null,
            status: "open",
          },
        });
      }
    }

    await audit(user.id, `activity.${type}_created`, recordType, recordId, `Logged ${type} on ${recordType}`);
    return c.json({ activityId }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

activities.post("/activities/:id/comments", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const activity = await prisma.activity.findUnique({ where: { id: c.req.param("id") } });
    if (!activity) return jsonError(c, 404, "That activity no longer exists.");
    const comment = await prisma.activityComment.create({
      data: {
        activityId: activity.id,
        authorId: user.id,
        authorName: user.name,
        body: requiredString(body.body, "Comment", 4000),
      },
    });
    return c.json({ comment }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default activities;
