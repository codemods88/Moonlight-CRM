import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireUser } from "../lib/http";
import {applyIdFilter, buildFilterClauses, dateRangeFor, getListContext, simple, toCsv, type FieldHandler } from "../lib/list";
import { audit, ensureCompany, ensureUser } from "../services/recordWrite";
import { createActivity } from "../services/activity";
import { publishDomainEvent } from "../services/domainEvents";
import { dateValue, enumValue, idList, optionalString, requiredString } from "../lib/validate";
import { PRIORITIES } from "../seed/dataset";

const tasks = new Hono();

const TASK_TYPES = ["Call", "Email", "To-do"] as const;

async function ensureTaskContact(contactId: string | null | undefined): Promise<string | null> {
  if (!contactId) return null;
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, deletedAt: null },
    select: { id: true },
  });
  if (!contact) throw new HttpError(400, "That contact no longer exists.");
  return contact.id;
}

async function ensureTaskQueue(queueId: string | null | undefined): Promise<string | null> {
  if (!queueId) return null;
  const queue = await prisma.taskQueue.findFirst({ where: { id: queueId }, select: { id: true } });
  if (!queue) throw new HttpError(400, "That task queue no longer exists.");
  return queue.id;
}

const FILTERS: Record<string, FieldHandler> = {
  assigneeId: simple("assigneeId"),
  status: simple("status"),
  type: simple("type"),
  priority: simple("priority"),
  queueId: simple("queueId"),
  contactId: simple("contactId"),
  dueDate: (op, value) => {
    const range = dateRangeFor(op);
    if (range) return { dueDate: range };
    return simple("dueDate", (input) => new Date(input))(op, value);
  },
};

const include = {
  assignee: { select: { id: true, name: true, image: true } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true } },
  company: { select: { id: true, name: true } },
  queue: { select: { id: true, name: true } },
} satisfies Prisma.TaskInclude;

async function buildWhere(context: Awaited<ReturnType<typeof getListContext>>) {
  const clauses = buildFilterClauses(context.filters, FILTERS, context.userId);
  if (context.search) {
    const search = context.search.trim();
    const matches: Record<string, unknown>[] = [
        { title: { contains: search } },
        { notes: { contains: search } },
        { contact: { firstName: { contains: search } } },
        { contact: { lastName: { contains: search } } },
        { company: { name: { contains: search } } },
    ];
    const tokens = search.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      matches.push({
        AND: tokens.map((token) => ({
          OR: [
            { title: { contains: token } },
            { contact: { firstName: { contains: token } } },
            { contact: { lastName: { contains: token } } },
            { company: { name: { contains: token } } },
          ],
        })),
      });
    }
    clauses.push({ OR: matches });
  }
  return { AND: clauses } as Prisma.TaskWhereInput;
}

function sortClause(sort: string, dir: "asc" | "desc") {
  const field = {
    title: { title: dir },
    status: { status: dir },
    dueDate: { dueDate: dir },
    type: { type: dir },
    priority: { priority: dir },
    assignee: { assignee: { name: dir } },
    queue: { queue: { name: dir } },
    contact: { contact: { lastName: dir } },
  }[sort] ?? { dueDate: dir };
  return [field, { id: dir }];
}

tasks.get("/tasks", async (c) => {
  try {
    const context = await getListContext(c, "task", { sort: "dueDate", dir: "asc" });
    const where = await buildWhere(context);
    const [rows, total] = await Promise.all([
      prisma.task.findMany({
        where,
        include,
        orderBy: sortClause(context.sort, context.dir) as Prisma.TaskOrderByWithRelationInput[],
        skip: context.skip,
        take: context.take,
      }),
      prisma.task.count({ where }),
    ]);
    const counts = await prisma.task.groupBy({ by: ["status"], _count: { _all: true } });
    return c.json({
      rows,
      total,
      page: context.page,
      pageSize: context.pageSize,
      sort: context.sort,
      dir: context.dir,
      statusCounts: Object.fromEntries(counts.map((item) => [item.status, item._count._all])),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.get("/tasks/export", async (c) => {
  try {
    const context = await getListContext(c, "task", { sort: "dueDate", dir: "asc" });
    const where = applyIdFilter(await buildWhere(context), c.req.query("ids"));
    const rows = await prisma.task.findMany({
      where,
      include,
      orderBy: sortClause(context.sort, context.dir) as Prisma.TaskOrderByWithRelationInput[],
      take: 5000,
    });
    await audit(context.userId, "task.exported", "task", null, `Exported ${rows.length} tasks`, {
      format: "csv",
      ids: Boolean(c.req.query("ids")),
    });
    const csv = toCsv(
      ["Title", "Status", "Due date", "Type", "Priority", "Assignee", "Queue", "Contact", "Company"],
      rows.map((row) => [
        row.title,
        row.status,
        row.dueDate.toISOString(),
        row.type,
        row.priority,
        row.assignee?.name,
        row.queue?.name,
        row.contact ? `${row.contact.firstName} ${row.contact.lastName}` : "",
        row.company?.name,
      ]),
    );
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="moonlight-tasks.csv"',
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.post("/tasks", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const title = requiredString(body.title, "Task title", 200);
    const dueDate = dateValue(body.dueDate ?? new Date().toISOString(), "Due date");
    const assigneeId = await ensureUser(body.assigneeId ?? user.id);
    const contactId = await ensureTaskContact(
      typeof body.contactId === "string" && body.contactId ? body.contactId : null,
    );
    const companyId = await ensureCompany(
      typeof body.companyId === "string" && body.companyId ? body.companyId : null,
    );
    const queueId = await ensureTaskQueue(
      typeof body.queueId === "string" && body.queueId ? body.queueId : null,
    );
    const created = await prisma.task.create({
      data: {
        title,
        dueDate,
        dueTime: optionalString(body.dueTime, "Time", 10) ?? "09:00",
        type: enumValue(body.type ?? "To-do", TASK_TYPES, "Task type"),
        priority: enumValue(body.priority ?? "Medium", PRIORITIES, "Priority"),
        assigneeId,
        contactId,
        companyId,
        queueId,
        notes: optionalString(body.notes, "Notes", 2000),
        status: "open",
      },
      include,
    });
    const associations: { recordType: "contact" | "company"; recordId: string }[] = [];
    if (contactId) associations.push({ recordType: "contact", recordId: contactId });
    if (companyId) associations.push({ recordType: "company", recordId: companyId });
    if (associations.length) {
      await createActivity({
        type: "task",
        title: `Task created: ${title}`,
        body: optionalString(body.notes, "Notes", 2000) ?? `Due ${dueDate.toISOString().slice(0, 10)}.`,
        ownerId: user.id,
        associations,
      });
    }
    await audit(user.id, "task.created", "task", created.id, `Created task ${title}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.patch("/tasks/:id/complete", async (c) => {
  try {
    const { user } = await requireUser(c);
    const task = await prisma.task.findUnique({ where: { id: c.req.param("id") } });
    if (!task) return jsonError(c, 404, "That task could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const completed = body.completed !== false;
    if (task.status === (completed ? "completed" : "open")) {
      return c.json({ record: task, changed: false });
    }
    const updated = await prisma.$transaction(async (tx) => {
      const updated = await tx.task.update({
        where: { id: task.id },
        data: {
          status: completed ? "completed" : "open",
          completedAt: completed ? new Date() : null,
          userModified: true,
        },
        include,
      });
      if (completed) {
        await publishDomainEvent(
          {
            type: "task.completed",
            aggregateType: "task",
            aggregateId: task.id,
            payload: {
              name: task.title,
              task: { id: task.id, title: task.title, assigneeId: task.assigneeId },
            },
          },
          { tx },
        );
      }
      return updated;
    });
    if (completed) {
      const associations: { recordType: "contact" | "company"; recordId: string }[] = [];
      if (task.contactId) associations.push({ recordType: "contact", recordId: task.contactId });
      if (task.companyId) associations.push({ recordType: "company", recordId: task.companyId });
      if (associations.length) {
        await createActivity({
          type: "task_completion",
          title: `Task completed: ${task.title}`,
          body: `Completed by ${updated.assignee?.name ?? "a teammate"}.`,
          ownerId: user.id,
          associations,
        });
      }
    }
    await audit(user.id, completed ? "task.completed" : "task.reopened", "task", task.id, task.title);
    return c.json({ record: updated, changed: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.patch("/tasks/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.task.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That task could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.TaskUpdateInput = { userModified: true };
    if (body.title !== undefined) data.title = requiredString(body.title, "Task title", 200);
    if (body.dueDate !== undefined) data.dueDate = dateValue(body.dueDate, "Due date");
    if (body.dueTime !== undefined) data.dueTime = optionalString(body.dueTime, "Time", 10);
    if (body.type !== undefined) data.type = enumValue(body.type, TASK_TYPES, "Task type");
    if (body.priority !== undefined) data.priority = enumValue(body.priority, PRIORITIES, "Priority");
    if (body.notes !== undefined) data.notes = optionalString(body.notes, "Notes", 2000);
    if (body.assigneeId !== undefined) data.assignee = { connect: { id: await ensureUser(body.assigneeId) } };
    if (body.queueId !== undefined) {
      const queueId = await ensureTaskQueue(body.queueId ? String(body.queueId) : null);
      data.queue = queueId ? { connect: { id: queueId } } : { disconnect: true };
    }
    if (body.contactId !== undefined) {
      const contactId = await ensureTaskContact(body.contactId ? String(body.contactId) : null);
      data.contact = contactId ? { connect: { id: contactId } } : { disconnect: true };
    }
    if (body.companyId !== undefined) {
      const companyId = await ensureCompany(body.companyId ? String(body.companyId) : null);
      data.company = companyId ? { connect: { id: companyId } } : { disconnect: true };
    }
    const updated = await prisma.task.update({ where: { id: existing.id }, data, include });
    await audit(user.id, "task.updated", "task", existing.id, `Updated task ${updated.title}`);
    return c.json({ record: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.delete("/tasks/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.task.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That task could not be found.");
    await prisma.task.delete({ where: { id: existing.id } });
    await audit(user.id, "task.deleted", "task", existing.id, `Deleted task ${existing.title}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tasks.post("/tasks/bulk", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const ids = idList(body.ids);
    const action = requiredString(body.action, "Action", 40);
    const payload = (body.payload ?? {}) as Record<string, unknown>;
    if (action === "complete") {
      const result = await prisma.$transaction(async (tx) => {
        const tasks = await tx.task.findMany({
          where: { id: { in: ids }, status: "open" },
          select: { id: true, title: true, assigneeId: true },
        });
        await tx.task.updateMany({
          where: { id: { in: ids }, status: "open" },
          data: { status: "completed", completedAt: new Date(), userModified: true },
        });
        for (const task of tasks) {
          await publishDomainEvent(
            {
              type: "task.completed",
              aggregateType: "task",
              aggregateId: task.id,
              payload: {
                name: task.title,
                task: { id: task.id, title: task.title, assigneeId: task.assigneeId },
              },
            },
            { tx },
          );
        }
        return { count: tasks.length };
      });
      await audit(user.id, "task.bulk_completed", "task", null, `Completed ${result.count} tasks`);
      return c.json({ updated: result.count });
    }
    if (action === "assign") {
      const assigneeId = await ensureUser(payload.assigneeId as string);
      const result = await prisma.task.updateMany({
        where: { id: { in: ids } },
        data: { assigneeId, userModified: true },
      });
      await audit(user.id, "task.bulk_assigned", "task", null, `Assigned ${result.count} tasks`);
      return c.json({ updated: result.count });
    }
    if (action === "delete") {
      const result = await prisma.task.deleteMany({ where: { id: { in: ids } } });
      await audit(user.id, "task.bulk_deleted", "task", null, `Deleted ${result.count} tasks`);
      return c.json({ deleted: result.count });
    }
    return jsonError(c, 400, "Unsupported bulk action.");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default tasks;
