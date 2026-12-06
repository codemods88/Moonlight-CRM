import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, pagination, requireUser } from "../lib/http";
import {applyIdFilter, buildFilterClauses, getListContext, simple, type FieldHandler } from "../lib/list";
import { csvResponse, toCsv } from "../lib/csv";
import { isPostgres } from "../lib/database";

import { audit, ensureCompany, ensureUser, setTicketCompany, setTicketContact } from "../services/recordWrite";
import { createActivity, getTimeline } from "../services/activity";
import { ticketSummary } from "../services/summary";
import { enumValue, idList, optionalString, requiredString } from "../lib/validate";
import { PRIORITIES, TICKET_CATEGORIES, TICKET_SOURCES, TICKET_STATUSES } from "../seed/dataset";

const tickets = new Hono();

const FILTERS: Record<string, FieldHandler> = {
  ownerId: simple("ownerId"),
  status: simple("status"),
  priority: simple("priority"),
  source: simple("source"),
  category: simple("category"),
  createdAt: simple("createdAt", (value) => new Date(value)),
};

const include = {
  owner: { select: { id: true, name: true, image: true } },
  primaryContact: { select: { id: true, firstName: true, lastName: true, email: true, companyId: true } },
  company: { select: { id: true, name: true } },
} satisfies Prisma.TicketInclude;

async function buildWhere(context: Awaited<ReturnType<typeof getListContext>>) {
  const clauses = buildFilterClauses(context.filters, FILTERS, context.userId);
  if (context.search) {
    const search = context.search.trim();
    const matches: Record<string, unknown>[] = [
        { name: { contains: search } },
        { description: { contains: search } },
        { primaryContact: { firstName: { contains: search } } },
        { primaryContact: { lastName: { contains: search } } },
        { company: { name: { contains: search } } },
    ];
    const tokens = search.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      matches.push({
        AND: tokens.map((token) => ({
          OR: [
            { name: { contains: token } },
            { description: { contains: token } },
            { primaryContact: { firstName: { contains: token } } },
            { primaryContact: { lastName: { contains: token } } },
            { company: { name: { contains: token } } },
          ],
        })),
      });
    }
    clauses.push({ OR: matches });
  }
  const openOnly = context.filters.find((filter) => filter.field === "openOnly");
  if (openOnly) clauses.push({ NOT: { status: "Closed" } });
  return { deletedAt: null, AND: clauses } as Prisma.TicketWhereInput;
}

function sortClause(sort: string, dir: "asc" | "desc") {
  const field = {
    name: { name: dir },
    status: { status: dir },
    priority: { priority: dir },
    owner: { owner: { name: dir } },
    createDate: { createdAt: dir },
    source: { source: dir },
    contact: { primaryContact: { lastName: dir } },
    category: { category: dir },
  }[sort] ?? { createdAt: dir };
  return [field, { id: dir }];
}

tickets.get("/tickets", async (c) => {
  try {
    const context = await getListContext(c, "ticket", { sort: "createDate", dir: "desc" });
    const where = await buildWhere(context);
    const [rows, total] = await Promise.all([
      prisma.ticket.findMany({
        where,
        include,
        orderBy: sortClause(context.sort, context.dir) as Prisma.TicketOrderByWithRelationInput[],
        skip: context.skip,
        take: context.take,
      }),
      prisma.ticket.count({ where }),
    ]);
    const withAge = rows.map((row) => ({
      ...row,
      daysInStatus: Math.max(0, Math.floor((Date.now() - row.updatedAt.getTime()) / 86400000)),
    }));
    return c.json({ rows: withAge, total, page: context.page, pageSize: context.pageSize, sort: context.sort, dir: context.dir });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

type TicketSummaryCounts = {
  all: number;
  unassigned: number;
  mine: number;
  open: number;
  closed: number;
  following: number;
  new: number;
  waitingOnUs: number;
  highPriority: number;
};

async function ticketSummaryCounts(
  db: Pick<Prisma.TransactionClient, "ticket">,
  userId: string,
): Promise<TicketSummaryCounts> {
  const groups = await db.ticket.groupBy({
    by: ["status", "priority", "ownerId"],
    where: { deletedAt: null },
    _count: { _all: true },
  });
  const counts: TicketSummaryCounts = {
    all: 0,
    unassigned: 0,
    mine: 0,
    open: 0,
    closed: 0,
    following: 0,
    new: 0,
    waitingOnUs: 0,
    highPriority: 0,
  };
  for (const group of groups) {
    const count = group._count._all;
    counts.all += count;
    if (!group.ownerId) counts.unassigned += count;
    if (group.ownerId === userId) counts.mine += count;
    if (group.status === "Closed") {
      counts.closed += count;
      continue;
    }
    counts.open += count;
    if (group.ownerId === userId) counts.following += count;
    if (group.priority === "High") counts.highPriority += count;
    if (group.status === "New") counts.new += count;
    if (group.status === "Waiting on us") counts.waitingOnUs += count;
  }
  return counts;
}

function summaryTransactionOptions() {
  return {
    isolationLevel: (isPostgres() ? "RepeatableRead" : "Serializable") as Prisma.TransactionIsolationLevel,
  };
}

tickets.get("/tickets/summary", async (c) => {
  try {
    const { user } = await requireUser(c);
    const includeRows = c.req.query("include") === "rows";
    if (!includeRows) {
      return c.json({ counts: await ticketSummaryCounts(prisma, user.id) });
    }

    // The Help Desk summary is always the unfiltered workspace view. Read the
    // grouped counts and the requested page in one snapshot so the KPI counts,
    // total, pager and rows cannot describe different moments.
    const { page, pageSize, skip, take } = pagination(c);
    const sort = c.req.query("sort") ?? "createDate";
    const dir = c.req.query("dir") === "asc" ? "asc" : "desc";
    const snapshot = await prisma.$transaction(
      async (tx) => {
        const counts = await ticketSummaryCounts(tx, user.id);
        const rows = await tx.ticket.findMany({
          where: { deletedAt: null },
          include,
          orderBy: sortClause(sort, dir) as Prisma.TicketOrderByWithRelationInput[],
          skip,
          take,
        });
        return { counts, rows, total: counts.all, page, pageSize, sort, dir };
      },
      summaryTransactionOptions(),
    );
    const withAge = snapshot.rows.map((row) => ({
      ...row,
      daysInStatus: Math.max(0, Math.floor((Date.now() - row.updatedAt.getTime()) / 86400000)),
    }));
    return c.json({ ...snapshot, rows: withAge });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.get("/tickets/board", async (c) => {
  try {
    await requireUser(c);
    const pipeline = await prisma.pipeline.findFirst({
      where: { objectType: "ticket", isDefault: true },
      include: { stages: { orderBy: { order: "asc" } } },
    });
    const ownerId = c.req.query("ownerId");
    const where: Prisma.TicketWhereInput = { deletedAt: null };
    if (ownerId) where.ownerId = ownerId;
    const rows = await prisma.ticket.findMany({ where, include, orderBy: [{ updatedAt: "desc" }] });
    const statuses = pipeline?.stages.map((stage) => stage.name) ?? [...TICKET_STATUSES];
    const columns = statuses.map((status, index) => ({
      stage: pipeline?.stages[index] ?? { id: status, name: status, probability: 0, order: index + 1 },
      tickets: rows
        .filter((ticket) => ticket.status === status)
        .map((ticket) => ({
          ...ticket,
          daysInStatus: Math.max(0, Math.floor((Date.now() - ticket.updatedAt.getTime()) / 86400000)),
        })),
    }));
    return c.json({ pipeline, columns });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.get("/tickets/export", async (c) => {
  try {
    const context = await getListContext(c, "ticket", { sort: "createDate", dir: "desc" });
    const where = applyIdFilter(await buildWhere(context), c.req.query("ids"));
    // Exports are intentionally capped so a single instance cannot be asked for an unbounded response.
    const rows = await prisma.ticket.findMany({
      where,
      include,
      orderBy: sortClause(context.sort, context.dir) as Prisma.TicketOrderByWithRelationInput[],
      take: 10000,
    });
    await audit(context.userId, "ticket.exported", "ticket", null, `Exported ${rows.length} tickets`, {
      format: "csv",
      ids: Boolean(c.req.query("ids")),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        { key: "name", label: "Ticket name" },
        { key: "status", label: "Status" },
        { key: "priority", label: "Priority" },
        { key: "owner", label: "Owner" },
        { key: "source", label: "Source" },
        { key: "contact", label: "Contact" },
        { key: "category", label: "Category" },
        { key: "createdAt", label: "Created" },
        { key: "closedAt", label: "Closed at" },
      ],
      rows.map((row) => ({
        name: row.name,
        status: row.status,
        priority: row.priority,
        owner: row.owner?.name,
        source: row.source,
        contact: row.primaryContact ? `${row.primaryContact.firstName} ${row.primaryContact.lastName}` : "",
        category: row.category,
        createdAt: row.createdAt.toISOString(),
        closedAt: row.closedAt?.toISOString(),
      })),
    );
    return csvResponse(csv, `moonlight-tickets-${stamp}.csv`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.post("/tickets", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Ticket name", 180);
    const primaryContactId = requiredString(body.primaryContactId, "Contact", 80);
    const contact = await prisma.contact.findFirst({ where: { id: primaryContactId, deletedAt: null } });
    if (!contact) return jsonError(c, 400, "That contact could not be found.");
    const ownerId = await ensureUser(body.ownerId ?? user.id);
    const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : contact.companyId);
    const status = enumValue(body.status ?? "New", TICKET_STATUSES, "Status");
    const created = await prisma.ticket.create({
      data: {
        name,
        description: optionalString(body.description, "Description", 4000),
        status,
        priority: enumValue(body.priority ?? "Medium", PRIORITIES, "Priority"),
        ownerId,
        source: enumValue(body.source ?? "Form", TICKET_SOURCES, "Source"),
        category: enumValue(body.category ?? "General inquiry", TICKET_CATEGORIES, "Category"),
        primaryContactId: contact.id,
        companyId,
        closedAt: status === "Closed" ? new Date() : null,
        contacts: { create: [{ contactId: contact.id, isPrimary: true }] },
        companies: companyId ? { create: [{ companyId, isPrimary: true }] } : undefined,
      },
      include,
    });
    await createActivity({
      type: "note",
      title: `Ticket created — ${created.category}`,
      body: created.description ?? created.name,
      ownerId: user.id,
      associations: [
        { recordType: "ticket", recordId: created.id },
        { recordType: "contact", recordId: contact.id },
        ...(companyId ? [{ recordType: "company" as const, recordId: companyId }] : []),
      ],
    });
    await audit(user.id, "ticket.created", "ticket", created.id, `Created ticket ${created.name}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.get("/tickets/:id", async (c) => {
  try {
    await requireUser(c);
    const ticket = await prisma.ticket.findFirst({
      where: { id: c.req.param("id"), deletedAt: null },
      include: {
        ...include,
        contacts: {
          include: { contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } } },
        },
        companies: { include: { company: { select: { id: true, name: true, city: true, industry: true } } } },
      },
    });
    if (!ticket) return jsonError(c, 404, "That ticket could not be found.");
    const [activities, summary] = await Promise.all([
      getTimeline({ recordType: "ticket", recordId: ticket.id }),
      ticketSummary(ticket.id),
    ]);
    return c.json({
      record: { ...ticket, daysInStatus: Math.max(0, Math.floor((Date.now() - ticket.updatedAt.getTime()) / 86400000)) },
      activities,
      ...summary,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.patch("/tickets/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.ticket.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That ticket could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.TicketUpdateInput = { userModified: true };
    if (body.name !== undefined) data.name = requiredString(body.name, "Ticket name", 180);
    if (body.description !== undefined) data.description = optionalString(body.description, "Description", 4000);
    if (body.priority !== undefined) data.priority = enumValue(body.priority, PRIORITIES, "Priority");
    if (body.source !== undefined) data.source = enumValue(body.source, TICKET_SOURCES, "Source");
    if (body.category !== undefined) data.category = enumValue(body.category, TICKET_CATEGORIES, "Category");
    if (body.ownerId !== undefined) data.owner = { connect: { id: await ensureUser(body.ownerId) } };
    if (body.status !== undefined) {
      const status = enumValue(body.status, TICKET_STATUSES, "Status");
      data.status = status;
      if (status === "Closed" && existing.status !== "Closed") data.closedAt = new Date();
      if (status !== "Closed") data.closedAt = null;
    }
    if (body.primaryContactId !== undefined) {
      const contactId = requiredString(body.primaryContactId, "Contact", 80);
      const contact = await prisma.contact.findFirst({ where: { id: contactId, deletedAt: null } });
      if (!contact) return jsonError(c, 400, "That contact could not be found.");
      data.primaryContact = { connect: { id: contact.id } };
      await setTicketContact(existing.id, contact.id);
    }
    const updated = await prisma.ticket.update({ where: { id: existing.id }, data });
    if (body.companyId !== undefined) {
      const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : null);
      await setTicketCompany(existing.id, companyId);
    }
    if (body.status !== undefined && body.status !== existing.status) {
      const associations: { recordType: "ticket" | "contact" | "company"; recordId: string }[] = [
        { recordType: "ticket", recordId: existing.id },
      ];
      if (existing.primaryContactId) associations.push({ recordType: "contact", recordId: existing.primaryContactId });
      if (existing.companyId) associations.push({ recordType: "company", recordId: existing.companyId });
      await createActivity({
        type: "stage_change",
        title: `Ticket status changed to ${body.status}`,
        body: `Support ticket moved from ${existing.status} to ${body.status}.`,
        ownerId: user.id,
        associations,
      });
    }
    const ticketFields = ["name", "description", "priority", "source", "category", "ownerId", "primaryContactId", "companyId"].filter(
      (field) => body[field] !== undefined,
    );
    if (ticketFields.length) {
      await createActivity({
        type: "note",
        title: "Ticket details updated",
        body: `Updated ${ticketFields.join(", ")} on ${existing.name}.`,
        ownerId: user.id,
        associations: [{ recordType: "ticket", recordId: existing.id }],
      });
    }
    await audit(user.id, "ticket.updated", "ticket", existing.id, `Updated ticket ${updated.name}`);
    return c.json({ record: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.patch("/tickets/:id/status", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.ticket.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That ticket could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const status = enumValue(body.status, TICKET_STATUSES, "Status");
    if (status === existing.status) return c.json({ record: existing, changed: false });
    const updated = await prisma.ticket.update({
      where: { id: existing.id },
      data: {
        status,
        closedAt: status === "Closed" ? new Date() : null,
        userModified: true,
      },
    });
    const associations: { recordType: "ticket" | "contact" | "company"; recordId: string }[] = [
      { recordType: "ticket", recordId: existing.id },
    ];
    if (existing.primaryContactId) associations.push({ recordType: "contact", recordId: existing.primaryContactId });
    if (existing.companyId) associations.push({ recordType: "company", recordId: existing.companyId });
    await createActivity({
      type: "stage_change",
      title: `Ticket status changed to ${status}`,
      body: `Support ticket moved from ${existing.status} to ${status}.`,
      ownerId: user.id,
      associations,
    });
    await audit(user.id, "ticket.status_changed", "ticket", existing.id, `Moved ticket to ${status}`);
    return c.json({ record: updated, changed: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.delete("/tickets/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.ticket.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That ticket could not be found.");
    await prisma.ticket.update({ where: { id: existing.id }, data: { deletedAt: new Date(), userModified: true } });
    await audit(user.id, "ticket.deleted", "ticket", existing.id, `Deleted ticket ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

tickets.post("/tickets/bulk", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const ids = idList(body.ids);
    const action = requiredString(body.action, "Action", 40);
    const payload = (body.payload ?? {}) as Record<string, unknown>;

    if (action === "assign") {
      const ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.ticket.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { ownerId, userModified: true },
      });
      await audit(user.id, "ticket.bulk_assigned", "ticket", null, `Assigned ${result.count} tickets`);
      return c.json({ updated: result.count });
    }
    if (action === "edit") {
      const data: Record<string, unknown> = { userModified: true };
      if (payload.priority !== undefined) data.priority = enumValue(payload.priority, PRIORITIES, "Priority");
      if (payload.status !== undefined) data.status = enumValue(payload.status, TICKET_STATUSES, "Status");
      if (payload.ownerId !== undefined) data.ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.ticket.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: data as Prisma.TicketUpdateManyMutationInput,
      });
      await audit(user.id, "ticket.bulk_edited", "ticket", null, `Edited ${result.count} tickets`);
      return c.json({ updated: result.count });
    }
    if (action === "delete") {
      const result = await prisma.ticket.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { deletedAt: new Date(), userModified: true },
      });
      await audit(user.id, "ticket.bulk_deleted", "ticket", null, `Deleted ${result.count} tickets`);
      return c.json({ deleted: result.count });
    }
    return jsonError(c, 400, "Unsupported bulk action.");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default tickets;
