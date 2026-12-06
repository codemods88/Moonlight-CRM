import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import {
  applyIdFilter,
  buildFilterClauses,
  getListContext,
  simple,
  type FieldHandler,
} from "../lib/list";
import { csvResponse, toCsv } from "../lib/csv";

import { audit, ensureCompany, ensureUser, setContactCompany } from "../services/recordWrite";
import { createActivity } from "../services/activity";
import { contactSummary } from "../services/summary";
import { publishDomainEvent } from "../services/domainEvents";
import { getTimeline } from "../services/activity";
import {
  boolValue,
  dateValue,
  emailAddress,
  enumValue,
  idList,
  optionalEnum,
  optionalString,
  phoneNumber,
  requiredString,
} from "../lib/validate";
import { LEAD_STATUSES, LIFECYCLE_STAGES } from "../seed/dataset";

const contacts = new Hono();

const SORT_MAP: Record<string, unknown> = {
  name: [{ lastName: "asc" }, { firstName: "asc" }],
  email: { email: "asc" },
  phone: { phone: "asc" },
  owner: { owner: { name: "asc" } },
  company: { primaryCompany: { name: "asc" } },
  lastActivity: { lastActivityAt: "asc" },
  leadStatus: { leadStatus: "asc" },
  lifecycleStage: { lifecycleStage: "asc" },
  createDate: { createdAt: "asc" },
};

function sortClause(sort: string, dir: "asc" | "desc") {
  if (sort === "name") {
    return [{ lastName: dir }, { firstName: dir }, { id: dir }];
  }
  const field = {
    email: { email: dir },
    phone: { phone: dir },
    owner: { owner: { name: dir } },
    company: { primaryCompany: { name: dir } },
    lastActivity: { lastActivityAt: dir },
    leadStatus: { leadStatus: dir },
    lifecycleStage: { lifecycleStage: dir },
    createDate: { createdAt: dir },
  }[sort] ?? { createdAt: dir };
  return [field, { id: dir }];
}

const FILTERS: Record<string, FieldHandler> = {
  ownerId: simple("ownerId"),
  lifecycleStage: simple("lifecycleStage"),
  leadStatus: simple("leadStatus"),
  isHomeowner: (_op, value) => ({ isHomeowner: value === "true" }),
  companyId: simple("companyId"),
  createdAt: simple("createdAt", (value) => new Date(value)),
  lastActivityAt: simple("lastActivityAt", (value) => new Date(value)),
};

async function buildWhere(context: Awaited<ReturnType<typeof getListContext>>) {
  const clauses = buildFilterClauses(context.filters, FILTERS, context.userId);
  if (context.search) {
    const search = context.search.trim();
    const matches: Record<string, unknown>[] = [
        { firstName: { contains: search } },
        { lastName: { contains: search } },
        { email: { contains: search } },
        { phone: { contains: search } },
        { title: { contains: search } },
        { city: { contains: search } },
        { primaryCompany: { name: { contains: search } } },
    ];
    const tokens = search.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      matches.push({
        AND: tokens.map((token) => ({
          OR: [
            { firstName: { contains: token } },
            { lastName: { contains: token } },
            { email: { contains: token } },
            { title: { contains: token } },
            { city: { contains: token } },
            { primaryCompany: { name: { contains: token } } },
          ],
        })),
      });
    }
    clauses.push({ OR: matches });
  }
  return { deletedAt: null, AND: clauses } as Prisma.ContactWhereInput;
}

const include = {
  owner: { select: { id: true, name: true, image: true, email: true } },
  primaryCompany: { select: { id: true, name: true, city: true } },
} satisfies Prisma.ContactInclude;

contacts.get("/contacts", async (c) => {
  try {
    const context = await getListContext(c, "contact", { sort: "lastActivity", dir: "desc" });
    const where = await buildWhere(context);
    const [rows, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        include,
        orderBy: sortClause(context.sort, context.dir) as Prisma.ContactOrderByWithRelationInput[],
        skip: context.skip,
        take: context.take,
      }),
      prisma.contact.count({ where }),
    ]);
    return c.json({ rows, total, page: context.page, pageSize: context.pageSize, sort: context.sort, dir: context.dir });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.get("/contacts/export", async (c) => {
  try {
    const context = await getListContext(c, "contact", { sort: "lastActivity", dir: "desc" });
    const where = applyIdFilter(await buildWhere(context), c.req.query("ids"));
    // Exports are intentionally capped so a single instance cannot be asked for an unbounded response.
    const rows = await prisma.contact.findMany({
      where,
      include,
      orderBy: sortClause(context.sort, context.dir) as Prisma.ContactOrderByWithRelationInput[],
      take: 10000,
    });
    await audit(context.userId, "contact.exported", "contact", null, `Exported ${rows.length} contacts`, {
      format: "csv",
      ids: Boolean(c.req.query("ids")),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        { key: "firstName", label: "First name" },
        { key: "lastName", label: "Last name" },
        { key: "email", label: "Email" },
        { key: "phone", label: "Phone" },
        { key: "title", label: "Job title" },
        { key: "company", label: "Company" },
        { key: "owner", label: "Owner" },
        { key: "lifecycleStage", label: "Lifecycle stage" },
        { key: "leadStatus", label: "Lead status" },
        { key: "city", label: "City" },
        { key: "createdAt", label: "Created" },
      ],
      rows.map((row) => ({
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.email,
        phone: row.phone,
        title: row.title,
        company: row.primaryCompany?.name,
        owner: row.owner.name,
        lifecycleStage: row.lifecycleStage,
        leadStatus: row.leadStatus,
        city: row.city,
        createdAt: row.createdAt.toISOString(),
      })),
    );
    return csvResponse(csv, `moonlight-contacts-${stamp}.csv`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/** Groups active contacts that share a normalized email address. */
contacts.get("/contacts/duplicates", async (c) => {
  try {
    await requireUser(c);
    const rows = await prisma.contact.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        ownerId: true,
        companyId: true,
        lastActivityAt: true,
        createdAt: true,
        primaryCompany: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "asc" },
      take: 5000,
    });
    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = row.email.trim().toLowerCase();
      if (!key) continue;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    const duplicates = [...groups.entries()]
      .filter(([, contacts]) => contacts.length > 1)
      .map(([email, contacts]) => ({ email, contacts }))
      .sort((left, right) => right.contacts.length - left.contacts.length || left.email.localeCompare(right.email));
    return c.json({
      groups: duplicates,
      total: duplicates.reduce((sum, group) => sum + group.contacts.length - 1, 0),
      scanned: rows.length,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.post("/contacts", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const firstName = requiredString(body.firstName, "First name", 80);
    const lastName = requiredString(body.lastName, "Last name", 80);
    const email = emailAddress(body.email);
    const ownerId = await ensureUser(body.ownerId ?? user.id);
    const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : null);
    const created = await prisma.$transaction(async (tx) => {
      const created = await tx.contact.create({
      data: {
        firstName,
        lastName,
        email,
        phone: phoneNumber(body.phone),
        title: optionalString(body.title, "Job title", 120),
        city: optionalString(body.city, "City", 80) ?? "Sacramento",
        state: optionalString(body.state, "State", 40) ?? "CA",
        address: optionalString(body.address, "Address", 200),
        isHomeowner: boolValue(body.isHomeowner),
        lifecycleStage: optionalEnum(body.lifecycleStage, LIFECYCLE_STAGES, "Lifecycle stage") ?? "Lead",
        leadStatus: optionalEnum(body.leadStatus, LEAD_STATUSES, "Lead status") ?? "New",
        ownerId,
        companyId,
        companies: companyId ? { create: [{ companyId, isPrimary: true }] } : undefined,
      },
      include,
    });
      await publishDomainEvent(
        {
          type: "contact.created",
          aggregateType: "contact",
          aggregateId: created.id,
          payload: {
            name: `${created.firstName} ${created.lastName}`,
            contact: {
              id: created.id,
              firstName: created.firstName,
              lastName: created.lastName,
              email: created.email,
              ownerId: created.ownerId,
            },
          },
        },
        { tx },
      );
      return created;
    });
    await audit(user.id, "contact.created", "contact", created.id, `Created contact ${created.firstName} ${created.lastName}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.get("/contacts/:id", async (c) => {
  try {
    await requireUser(c);
    const contact = await prisma.contact.findFirst({
      where: { id: c.req.param("id"), deletedAt: null },
      include: {
        ...include,
        companies: { include: { company: { select: { id: true, name: true, city: true, industry: true } } } },
        deals: { include: { deal: { include: { stage: { select: { id: true, name: true, probability: true } } } } } },
        tickets: { include: { ticket: { select: { id: true, name: true, status: true, priority: true } } } },
        tasks: {
          where: { status: "open" },
          orderBy: { dueDate: "asc" },
          take: 8,
          include: { assignee: { select: { id: true, name: true } } },
        },
      },
    });
    if (!contact) return jsonError(c, 404, "That contact could not be found.");
    const [activities, summary] = await Promise.all([
      getTimeline({ recordType: "contact", recordId: contact.id }),
      contactSummary(contact.id),
    ]);
    return c.json({ record: contact, activities, ...summary });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.patch("/contacts/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.contact.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That contact could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.ContactUpdateInput = { userModified: true };
    if (body.firstName !== undefined) data.firstName = requiredString(body.firstName, "First name", 80);
    if (body.lastName !== undefined) data.lastName = requiredString(body.lastName, "Last name", 80);
    if (body.email !== undefined) data.email = emailAddress(body.email);
    if (body.phone !== undefined) data.phone = phoneNumber(body.phone);
    if (body.title !== undefined) data.title = optionalString(body.title, "Job title", 120);
    if (body.city !== undefined) data.city = optionalString(body.city, "City", 80) ?? "Sacramento";
    if (body.state !== undefined) data.state = optionalString(body.state, "State", 40) ?? "CA";
    if (body.address !== undefined) data.address = optionalString(body.address, "Address", 200);
    if (body.isHomeowner !== undefined) data.isHomeowner = boolValue(body.isHomeowner);
    if (body.lifecycleStage !== undefined) data.lifecycleStage = enumValue(body.lifecycleStage, LIFECYCLE_STAGES, "Lifecycle stage");
    if (body.leadStatus !== undefined) data.leadStatus = enumValue(body.leadStatus, LEAD_STATUSES, "Lead status");
    if (body.ownerId !== undefined) data.owner = { connect: { id: await ensureUser(body.ownerId) } };

    const updated = await prisma.$transaction(async (tx) => {
      const updated = await tx.contact.update({ where: { id: existing.id }, data, include });
      await publishDomainEvent(
        {
          type: "contact.updated",
          aggregateType: "contact",
          aggregateId: existing.id,
          payload: {
            name: `${updated.firstName} ${updated.lastName}`,
            contact: {
              id: updated.id,
              firstName: updated.firstName,
              lastName: updated.lastName,
              email: updated.email,
              ownerId: updated.ownerId,
            },
            changedFields: Object.keys(body),
          },
        },
        { tx },
      );
      return updated;
    });

    if (body.companyId !== undefined) {
      const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : null);
      await setContactCompany(existing.id, companyId);
    }

    if (body.lifecycleStage !== undefined && body.lifecycleStage !== existing.lifecycleStage) {
      await createActivity({
        type: "lifecycle_change",
        title: `Lifecycle stage changed to ${body.lifecycleStage}`,
        body: `Lifecycle stage moved from ${existing.lifecycleStage} to ${body.lifecycleStage}.`,
        ownerId: user.id,
        associations: [{ recordType: "contact", recordId: existing.id }],
      });
    }
    if (body.leadStatus !== undefined && body.leadStatus !== existing.leadStatus) {
      await createActivity({
        type: "note",
        title: `Lead status changed to ${body.leadStatus}`,
        body: `Lead status moved from ${existing.leadStatus} to ${body.leadStatus}.`,
        ownerId: user.id,
        associations: [{ recordType: "contact", recordId: existing.id }],
      });
    }

    const contactFields = ["firstName", "lastName", "email", "phone", "title", "city", "state", "address", "ownerId", "companyId"].filter(
      (field) => body[field] !== undefined,
    );
    const loggedSpecific =
      (body.lifecycleStage !== undefined && body.lifecycleStage !== existing.lifecycleStage) ||
      (body.leadStatus !== undefined && body.leadStatus !== existing.leadStatus);
    if (contactFields.length && !loggedSpecific) {
      await createActivity({
        type: "note",
        title: "Contact details updated",
        body: `Updated ${contactFields.join(", ")} on ${existing.firstName} ${existing.lastName}.`,
        ownerId: user.id,
        associations: [{ recordType: "contact", recordId: existing.id }],
      });
    }
    await audit(user.id, "contact.updated", "contact", existing.id, `Updated ${updated.firstName} ${updated.lastName}`);
    const fresh = await prisma.contact.findUnique({ where: { id: existing.id }, include });
    return c.json({ record: fresh });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/**
 * Merges a duplicate source contact into a target. The source is soft-deleted,
 * never hard-deleted, and every relation is moved in one transaction so a
 * failed merge cannot leave half the history on the wrong record.
 */
contacts.post("/contacts/:id/merge", async (c) => {
  try {
    const { user } = await requireUser(c);
    const sourceId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const targetId = requiredString(body.targetId, "Target contact", 80);
    if (targetId === sourceId) return jsonError(c, 400, "Choose a different contact to merge into.");

    const [source, target] = await Promise.all([
      prisma.contact.findFirst({ where: { id: sourceId, deletedAt: null } }),
      prisma.contact.findFirst({ where: { id: targetId, deletedAt: null } }),
    ]);
    if (!source) return jsonError(c, 404, "The contact to merge could not be found.");
    if (!target) return jsonError(c, 404, "The target contact could not be found.");

    const counts = await prisma.$transaction(async (tx) => {
      const conversations = await tx.conversation.updateMany({
        where: { contactId: source.id },
        data: { contactId: target.id },
      });
      const tasks = await tx.task.updateMany({
        where: { contactId: source.id },
        data: { contactId: target.id },
      });
      const outbox = await tx.emailOutbox.updateMany({
        where: { contactId: source.id },
        data: { contactId: target.id },
      });
      await tx.deal.updateMany({
        where: { primaryContactId: source.id },
        data: { primaryContactId: target.id },
      });
      await tx.ticket.updateMany({
        where: { primaryContactId: source.id },
        data: { primaryContactId: target.id },
      });

      // Join tables have unique keys; keep the target's row when both sides
      // already reference the same deal, ticket, company or sequence.
      let deals = 0;
      for (const row of await tx.dealContact.findMany({ where: { contactId: source.id } })) {
        const existing = await tx.dealContact.findUnique({
          where: { dealId_contactId: { dealId: row.dealId, contactId: target.id } },
        });
        if (existing) await tx.dealContact.delete({ where: { id: row.id } });
        else await tx.dealContact.update({ where: { id: row.id }, data: { contactId: target.id } });
        deals += 1;
      }
      let tickets = 0;
      for (const row of await tx.ticketContact.findMany({ where: { contactId: source.id } })) {
        const existing = await tx.ticketContact.findUnique({
          where: { ticketId_contactId: { ticketId: row.ticketId, contactId: target.id } },
        });
        if (existing) await tx.ticketContact.delete({ where: { id: row.id } });
        else await tx.ticketContact.update({ where: { id: row.id }, data: { contactId: target.id } });
        tickets += 1;
      }
      let enrollments = 0;
      for (const row of await tx.enrollment.findMany({ where: { contactId: source.id } })) {
        const existing = await tx.enrollment.findUnique({
          where: { sequenceId_contactId: { sequenceId: row.sequenceId, contactId: target.id } },
        });
        if (existing) await tx.enrollment.delete({ where: { id: row.id } });
        else await tx.enrollment.update({ where: { id: row.id }, data: { contactId: target.id } });
        enrollments += 1;
      }
      let companies = 0;
      const targetPrimary = await tx.contactCompany.findFirst({
        where: { contactId: target.id, isPrimary: true },
      });
      for (const row of await tx.contactCompany.findMany({ where: { contactId: source.id } })) {
        const existing = await tx.contactCompany.findUnique({
          where: { contactId_companyId: { contactId: target.id, companyId: row.companyId } },
        });
        if (existing) {
          if (row.isPrimary && !targetPrimary) {
            await tx.contactCompany.update({ where: { id: existing.id }, data: { isPrimary: true } });
          }
          await tx.contactCompany.delete({ where: { id: row.id } });
        } else {
          await tx.contactCompany.update({
            where: { id: row.id },
            data: { contactId: target.id, isPrimary: row.isPrimary && !targetPrimary },
          });
        }
        companies += 1;
      }

      let activities = 0;
      const sourceAssociations = await tx.activityAssociation.findMany({
        where: { recordType: "contact", recordId: source.id },
      });
      for (const association of sourceAssociations) {
        const existing = await tx.activityAssociation.findUnique({
          where: {
            activityId_recordType_recordId: {
              activityId: association.activityId,
              recordType: "contact",
              recordId: target.id,
            },
          },
        });
        if (existing) await tx.activityAssociation.delete({ where: { id: association.id } });
        else await tx.activityAssociation.update({ where: { id: association.id }, data: { recordId: target.id } });
        activities += 1;
      }

      if (!target.companyId && source.companyId) {
        await tx.contact.update({ where: { id: target.id }, data: { companyId: source.companyId } });
      }
      await tx.contact.update({
        where: { id: source.id },
        data: { deletedAt: new Date(), userModified: true },
      });
      return {
        conversations: conversations.count,
        tasks: tasks.count,
        outbox: outbox.count,
        deals,
        tickets,
        enrollments,
        companies,
        activities,
      };
    });

    await createActivity({
      type: "note",
      title: "Contacts merged",
      body: `Merged ${source.firstName} ${source.lastName} into ${target.firstName} ${target.lastName}. Moved ${counts.conversations} conversations, ${counts.tasks} tasks and ${counts.outbox} outbox messages.`,
      ownerId: user.id,
      associations: [{ recordType: "contact", recordId: target.id }],
    });
    await audit(
      user.id,
      "contact.merged",
      "contact",
      target.id,
      `Merged ${source.firstName} ${source.lastName} into ${target.firstName} ${target.lastName}`,
    );
    return c.json({ ok: true, targetId: target.id, merged: counts });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.delete("/contacts/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.contact.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That contact could not be found.");
    await prisma.$transaction(async (tx) => {
      await tx.contact.update({ where: { id: existing.id }, data: { deletedAt: new Date(), userModified: true } });
      await publishDomainEvent(
        {
          type: "contact.deleted",
          aggregateType: "contact",
          aggregateId: existing.id,
          payload: {
            name: `${existing.firstName} ${existing.lastName}`,
            contact: { id: existing.id, email: existing.email },
          },
        },
        { tx },
      );
    });
    await audit(user.id, "contact.deleted", "contact", existing.id, `Deleted ${existing.firstName} ${existing.lastName}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

contacts.post("/contacts/bulk", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const ids = idList(body.ids);
    const action = requiredString(body.action, "Action", 40);
    const payload = (body.payload ?? {}) as Record<string, unknown>;

    if (action === "assign") {
      const ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.$transaction(async (tx) => {
        await tx.contact.updateMany({
          where: { id: { in: ids }, deletedAt: null },
          data: { ownerId, userModified: true },
        });
        const contacts = await tx.contact.findMany({
          where: { id: { in: ids }, deletedAt: null },
          select: { id: true, firstName: true, lastName: true, email: true },
        });
        for (const contact of contacts) {
          await publishDomainEvent(
            {
              type: "contact.updated",
              aggregateType: "contact",
              aggregateId: contact.id,
              payload: {
                name: `${contact.firstName} ${contact.lastName}`,
                contact: {
                  id: contact.id,
                  firstName: contact.firstName,
                  lastName: contact.lastName,
                  email: contact.email,
                  ownerId,
                },
                changedFields: ["ownerId"],
              },
            },
            { tx },
          );
        }
        return { count: contacts.length };
      });
      await audit(user.id, "contact.bulk_assigned", "contact", null, `Assigned ${result.count} contacts`);
      return c.json({ updated: result.count });
    }

    if (action === "edit") {
      const data: Record<string, unknown> = { userModified: true };
      if (payload.leadStatus !== undefined) data.leadStatus = enumValue(payload.leadStatus, LEAD_STATUSES, "Lead status");
      if (payload.lifecycleStage !== undefined)
        data.lifecycleStage = enumValue(payload.lifecycleStage, LIFECYCLE_STAGES, "Lifecycle stage");
      if (payload.ownerId !== undefined) data.ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.$transaction(async (tx) => {
        await tx.contact.updateMany({
          where: { id: { in: ids }, deletedAt: null },
          data: data as Prisma.ContactUpdateManyMutationInput,
        });
        const contacts = await tx.contact.findMany({
          where: { id: { in: ids }, deletedAt: null },
          select: { id: true, firstName: true, lastName: true, email: true, ownerId: true },
        });
        const changedFields = Object.keys(data).filter((field) => field !== "userModified");
        for (const contact of contacts) {
          await publishDomainEvent(
            {
              type: "contact.updated",
              aggregateType: "contact",
              aggregateId: contact.id,
              payload: {
                name: `${contact.firstName} ${contact.lastName}`,
                contact: {
                  id: contact.id,
                  firstName: contact.firstName,
                  lastName: contact.lastName,
                  email: contact.email,
                  ownerId: contact.ownerId,
                },
                changedFields,
              },
            },
            { tx },
          );
        }
        return { count: contacts.length };
      });
      await audit(user.id, "contact.bulk_edited", "contact", null, `Edited ${result.count} contacts`);
      return c.json({ updated: result.count });
    }

    if (action === "delete") {
      const result = await prisma.$transaction(async (tx) => {
        const contacts = await tx.contact.findMany({
          where: { id: { in: ids }, deletedAt: null },
          select: { id: true, firstName: true, lastName: true, email: true },
        });
        await tx.contact.updateMany({
          where: { id: { in: ids }, deletedAt: null },
          data: { deletedAt: new Date(), userModified: true },
        });
        for (const contact of contacts) {
          await publishDomainEvent(
            {
              type: "contact.deleted",
              aggregateType: "contact",
              aggregateId: contact.id,
              payload: {
                name: `${contact.firstName} ${contact.lastName}`,
                contact: { id: contact.id, email: contact.email },
              },
            },
            { tx },
          );
        }
        return { count: contacts.length };
      });
      await audit(user.id, "contact.bulk_deleted", "contact", null, `Deleted ${result.count} contacts`);
      return c.json({ deleted: result.count });
    }

    if (action === "create_tasks") {
      const title = requiredString(payload.title ?? "Follow up", "Task title", 200);
      const dueDate = dateValue(payload.dueDate ?? new Date().toISOString(), "Due date");
      const type = enumValue(payload.type ?? "To-do", ["Call", "Email", "To-do"] as const, "Task type");
      const priority = enumValue(payload.priority ?? "Medium", ["High", "Medium", "Low"] as const, "Priority");
      const assigneeId = await ensureUser((payload.assigneeId as string) ?? user.id);
      const queueId = typeof payload.queueId === "string" && payload.queueId ? payload.queueId : null;
      const records = await prisma.contact.findMany({ where: { id: { in: ids }, deletedAt: null } });
      await prisma.task.createMany({
        data: records.map((contact) => ({
          title,
          dueDate,
          dueTime: "09:00",
          type,
          priority,
          queueId,
          assigneeId,
          contactId: contact.id,
          companyId: contact.companyId,
          notes: optionalString(payload.notes, "Notes", 2000),
        })),
      });
      await audit(user.id, "contact.tasks_created", "contact", null, `Created ${records.length} follow-up tasks`);
      return c.json({ created: records.length });
    }

    if (action === "enroll") {
      const sequenceId = requiredString(payload.sequenceId, "Sequence", 80);
      const sequence = await prisma.sequence.findUnique({ where: { id: sequenceId } });
      if (!sequence) return jsonError(c, 404, "That sequence no longer exists.");
      const scopedContacts = await prisma.contact.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true },
      });
      if (scopedContacts.length !== ids.length) {
        return jsonError(c, 400, "One or more contacts no longer exist in this workspace.");
      }
      let created = 0;
      for (const contactId of scopedContacts.map((contact) => contact.id)) {
        const existing = await prisma.enrollment.findUnique({
          where: { sequenceId_contactId: { sequenceId, contactId } },
        });
        if (existing) continue;
        await prisma.enrollment.create({
          data: { sequenceId, contactId, status: "active", currentStep: 1, enrolledAt: new Date() },
        });
        created += 1;
      }
      await audit(user.id, "sequence.enrolled", "sequence", sequenceId, `Enrolled ${created} contacts in ${sequence.name}`);
      return c.json({ created });
    }

    return jsonError(c, 400, "Unsupported bulk action.");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default contacts;
