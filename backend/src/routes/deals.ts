import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import {applyIdFilter, buildFilterClauses, dateRangeFor, getListContext, simple, type FieldHandler } from "../lib/list";
import { csvResponse, toCsv } from "../lib/csv";

import { audit, ensureCompany, ensureUser, setDealCompany, setDealContact } from "../services/recordWrite";
import { changeDealStage } from "../services/dealStage";
import { publishDomainEvent } from "../services/domainEvents";
import { dealSummary } from "../services/summary";
import { createActivity, getTimeline } from "../services/activity";
import { dateValue, enumValue, idList, intValue, optionalString, requiredString } from "../lib/validate";
import { PRIORITIES } from "../seed/dataset";
import { formatWorkspaceMoney, getWorkspaceBehavior } from "../lib/workspaceBehavior";

const deals = new Hono();

const FILTERS: Record<string, FieldHandler> = {
  ownerId: simple("ownerId"),
  stageId: simple("stageId"),
  pipelineId: simple("pipelineId"),
  priority: simple("priority"),
  closeDate: (op, value) => {
    if (["thisMonth", "dueToday", "overdue", "upcoming"].includes(op)) {
      const range = dateRangeFor(op);
      return range ? { closeDate: range } : null;
    }
    return simple("closeDate", (input) => new Date(input))(op, value);
  },
  createdAt: simple("createdAt", (value) => new Date(value)),
};

const include = {
  owner: { select: { id: true, name: true, image: true } },
  stage: { select: { id: true, name: true, probability: true, order: true, isClosedWon: true, isClosedLost: true } },
  company: { select: { id: true, name: true } },
  primaryContact: { select: { id: true, firstName: true, lastName: true, email: true, city: true } },
} satisfies Prisma.DealInclude;

async function buildWhere(context: Awaited<ReturnType<typeof getListContext>>) {
  const clauses = buildFilterClauses(context.filters, FILTERS, context.userId);
  if (context.search) {
    const search = context.search.trim();
    const matches: Record<string, unknown>[] = [
        { name: { contains: search } },
        { company: { name: { contains: search } } },
        { primaryContact: { firstName: { contains: search } } },
        { primaryContact: { lastName: { contains: search } } },
    ];
    const tokens = search.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      matches.push({
        AND: tokens.map((token) => ({
          OR: [
            { name: { contains: token } },
            { company: { name: { contains: token } } },
            { primaryContact: { firstName: { contains: token } } },
            { primaryContact: { lastName: { contains: token } } },
          ],
        })),
      });
    }
    clauses.push({ OR: matches });
  }
  return { deletedAt: null, AND: clauses } as Prisma.DealWhereInput;
}

function sortClause(sort: string, dir: "asc" | "desc") {
  const field = {
    name: { name: dir },
    stage: { stage: { order: dir } },
    closeDate: { closeDate: dir },
    owner: { owner: { name: dir } },
    amount: { amount: dir },
    company: { company: { name: dir } },
    priority: { priority: dir },
    createDate: { createdAt: dir },
  }[sort] ?? { createdAt: dir };
  return [field, { id: dir }];
}

deals.get("/deals", async (c) => {
  try {
    const context = await getListContext(c, "deal", { sort: "closeDate", dir: "asc" });
    const where = await buildWhere(context);
    const [rows, total] = await Promise.all([
      prisma.deal.findMany({
        where,
        include,
        orderBy: sortClause(context.sort, context.dir) as Prisma.DealOrderByWithRelationInput[],
        skip: context.skip,
        take: context.take,
      }),
      prisma.deal.count({ where }),
    ]);
    return c.json({ rows, total, page: context.page, pageSize: context.pageSize, sort: context.sort, dir: context.dir });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.get("/deals/board", async (c) => {
  try {
    await requireUser(c);
    const pipelineId = c.req.query("pipelineId");
    const pipeline = await prisma.pipeline.findFirst({
      where: pipelineId ? { id: pipelineId } : { objectType: "deal", isDefault: true },
      include: { stages: { orderBy: { order: "asc" } } },
    });
    if (!pipeline) return jsonError(c, 404, "No deal pipeline is configured.");

    const where: Prisma.DealWhereInput = { deletedAt: null, pipelineId: pipeline.id };
    const ownerId = c.req.query("ownerId");
    if (ownerId) where.ownerId = ownerId;
    const search = c.req.query("q");
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { company: { name: { contains: search } } },
        { primaryContact: { firstName: { contains: search } } },
        { primaryContact: { lastName: { contains: search } } },
      ];
    }

    const rows = await prisma.deal.findMany({
      where,
      include,
      orderBy: [{ closeDate: "asc" }, { id: "asc" }],
    });

    const dealIds = rows.map((deal) => deal.id);
    const associations = dealIds.length
      ? await prisma.activityAssociation.findMany({
          where: { recordType: "deal", recordId: { in: dealIds } },
          select: { recordId: true, activity: { select: { occurredAt: true } } },
          orderBy: { activity: { occurredAt: "desc" } },
        })
      : [];
    const lastActivity = new Map<string, string>();
    for (const association of associations) {
      if (!lastActivity.has(association.recordId)) {
        lastActivity.set(association.recordId, association.activity.occurredAt.toISOString());
      }
    }

    const columns = pipeline.stages.map((stage) => {
      const stageDeals = rows
        .filter((deal) => deal.stageId === stage.id)
        .map((deal) => ({ ...deal, lastActivityAt: lastActivity.get(deal.id) ?? null }));
      const total = stageDeals.reduce((sum, deal) => sum + deal.amount, 0);
      return {
        stage,
        deals: stageDeals,
        count: stageDeals.length,
        total,
        weightedTotal: Math.round((total * stage.probability) / 100),
      };
    });

    return c.json({ pipeline, columns });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.get("/deals/export", async (c) => {
  try {
    const context = await getListContext(c, "deal", { sort: "closeDate", dir: "asc" });
    const where = applyIdFilter(await buildWhere(context), c.req.query("ids"));
    // Exports are intentionally capped so a single instance cannot be asked for an unbounded response.
    const rows = await prisma.deal.findMany({
      where,
      include,
      orderBy: sortClause(context.sort, context.dir) as Prisma.DealOrderByWithRelationInput[],
      take: 10000,
    });
    await audit(context.userId, "deal.exported", "deal", null, `Exported ${rows.length} deals`, {
      format: "csv",
      ids: Boolean(c.req.query("ids")),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        { key: "name", label: "Deal name" },
        { key: "stage", label: "Stage" },
        { key: "amount", label: "Amount" },
        { key: "closeDate", label: "Close date" },
        { key: "closedAt", label: "Closed at" },
        { key: "owner", label: "Owner" },
        { key: "company", label: "Company" },
        { key: "contact", label: "Primary contact" },
        { key: "priority", label: "Priority" },
        { key: "createdAt", label: "Created" },
      ],
      rows.map((row) => ({
        name: row.name,
        stage: row.stage.name,
        amount: row.amount,
        closeDate: row.closeDate.toISOString(),
        closedAt: row.closedAt?.toISOString(),
        owner: row.owner.name,
        company: row.company?.name,
        contact: `${row.primaryContact.firstName} ${row.primaryContact.lastName}`,
        priority: row.priority,
        createdAt: row.createdAt.toISOString(),
      })),
    );
    return csvResponse(csv, `moonlight-deals-${stamp}.csv`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.post("/deals", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Deal name", 180);
    const amount = intValue(body.amount, "Amount", 0, 100000000);
    const pipeline = await prisma.pipeline.findFirst({
      where: body.pipelineId ? { id: String(body.pipelineId) } : { objectType: "deal", isDefault: true },
      include: { stages: { orderBy: { order: "asc" } } },
    });
    if (!pipeline) return jsonError(c, 400, "No deal pipeline is configured.");
    const stageId = body.stageId ? String(body.stageId) : pipeline.stages[0]?.id;
    const stage = pipeline.stages.find((item) => item.id === stageId);
    if (!stage) return jsonError(c, 400, "Choose a valid stage for this pipeline.");
    const primaryContactId = requiredString(body.primaryContactId, "Primary contact", 80);
    const contact = await prisma.contact.findFirst({ where: { id: primaryContactId, deletedAt: null } });
    if (!contact) return jsonError(c, 400, "That primary contact could not be found.");
    const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : contact.companyId);
    const ownerId = await ensureUser(body.ownerId ?? contact.ownerId);
    const closeDate = dateValue(body.closeDate ?? new Date(Date.now() + 30 * 86400000).toISOString(), "Close date");
    const now = new Date();
    const isClosed = stage.isClosedWon || stage.isClosedLost;
    if (stage.isClosedLost && !body.lostReason) return jsonError(c, 400, "Choose a lost reason.");

    const created = await prisma.$transaction(async (tx) => {
      const created = await tx.deal.create({
      data: {
        name,
        amount,
        pipelineId: pipeline.id,
        stageId: stage.id,
        closeDate: stage.isClosedWon ? now : closeDate,
        closedAt: isClosed ? now : null,
        lostReason: stage.isClosedLost ? optionalString(body.lostReason, "Lost reason", 80) : null,
        priority: enumValue(body.priority ?? "Medium", PRIORITIES, "Priority"),
        ownerId,
        primaryContactId: contact.id,
        companyId,
        description: optionalString(body.description, "Description", 2000),
        contacts: { create: [{ contactId: contact.id, isPrimary: true }] },
        companies: companyId ? { create: [{ companyId, isPrimary: true }] } : undefined,
      },
      include,
      });

      await publishDomainEvent(
        {
          type: "deal.created",
          aggregateType: "deal",
          aggregateId: created.id,
          payload: {
            name: created.name,
            deal: {
              id: created.id,
              name: created.name,
              amount: created.amount,
              stageId: created.stageId,
              ownerId: created.ownerId,
            },
          },
        },
        { tx },
      );
      return created;
    });

    await createActivity({
      type: "note",
      title: `Deal created — ${stage.name}`,
      body: `Created deal ${created.name} for ${formatWorkspaceMoney(amount, behavior)} in ${stage.name}.`,
      ownerId: user.id,
      associations: [
        { recordType: "deal", recordId: created.id },
        { recordType: "contact", recordId: contact.id },
        ...(companyId ? [{ recordType: "company" as const, recordId: companyId }] : []),
      ],
    });
    if (behavior.notifyDealAssigned && ownerId !== user.id && user.workspaceId) {
      await prisma.notification.upsert({
        where: { dedupeKey: `deal-assigned:${created.id}:${ownerId}` },
        create: {
          workspaceId: user.workspaceId,
          userId: ownerId,
          type: "deal_assigned",
          title: `Deal assigned: ${created.name}`,
          body: `${user.name} assigned this deal to you.`,
          link: `/deals/${created.id}`,
          dedupeKey: `deal-assigned:${created.id}:${ownerId}`,
        },
        update: {},
      });
    }
    await audit(user.id, "deal.created", "deal", created.id, `Created deal ${created.name}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.get("/deals/:id", async (c) => {
  try {
    await requireUser(c);
    const deal = await prisma.deal.findFirst({
      where: { id: c.req.param("id"), deletedAt: null },
      include: {
        ...include,
        stage: true,
        pipeline: { include: { stages: { orderBy: { order: "asc" } } } },
        contacts: {
          include: { contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, title: true } } },
        },
        companies: { include: { company: { select: { id: true, name: true, city: true, industry: true } } } },
      },
    });
    if (!deal) return jsonError(c, 404, "That deal could not be found.");
    const [activities, summary] = await Promise.all([
      getTimeline({ recordType: "deal", recordId: deal.id }),
      dealSummary(deal.id),
    ]);
    return c.json({ record: deal, activities, ...summary });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.patch("/deals/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const existing = await prisma.deal.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That deal could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.DealUpdateInput = { userModified: true };
    let nextOwnerId: string | undefined;
    if (body.name !== undefined) data.name = requiredString(body.name, "Deal name", 180);
    if (body.amount !== undefined) data.amount = intValue(body.amount, "Amount", 0, 100000000);
    if (body.closeDate !== undefined) data.closeDate = dateValue(body.closeDate, "Close date");
    if (body.priority !== undefined) data.priority = enumValue(body.priority, PRIORITIES, "Priority");
    if (body.description !== undefined) data.description = optionalString(body.description, "Description", 2000);
    if (body.ownerId !== undefined) {
      nextOwnerId = await ensureUser(body.ownerId);
      data.owner = { connect: { id: nextOwnerId } };
    }
    if (body.primaryContactId !== undefined) {
      const contactId = requiredString(body.primaryContactId, "Primary contact", 80);
      const contact = await prisma.contact.findFirst({ where: { id: contactId, deletedAt: null } });
      if (!contact) return jsonError(c, 400, "That primary contact could not be found.");
      data.primaryContact = { connect: { id: contact.id } };
      await setDealContact(existing.id, contact.id);
    }
    await prisma.deal.update({ where: { id: existing.id }, data });
    if (body.companyId !== undefined) {
      const companyId = await ensureCompany(typeof body.companyId === "string" ? body.companyId : null);
      await setDealCompany(existing.id, companyId);
    }
    if (body.stageId !== undefined && body.stageId !== existing.stageId) {
      await changeDealStage({
        dealId: existing.id,
        stageId: String(body.stageId),
        userId: user.id,
        lostReason: typeof body.lostReason === "string" ? body.lostReason : null,
        publishEvent: (tx) =>
          publishDomainEvent(
            {
              type: "deal.stage_changed",
              aggregateType: "deal",
              aggregateId: existing.id,
              payload: {
                name: existing.name,
                deal: { id: existing.id, name: existing.name },
                fromStageId: existing.stageId,
                toStageId: String(body.stageId),
              },
            },
            { tx },
          ),
      });
    }
    const dealFields = ["name", "amount", "closeDate", "priority", "description", "ownerId", "primaryContactId", "companyId"].filter(
      (field) => body[field] !== undefined,
    );
    if (dealFields.length) {
      await createActivity({
        type: "note",
        title: "Deal details updated",
        body: `Updated ${dealFields.join(", ")} on ${existing.name}.`,
        ownerId: user.id,
        associations: [{ recordType: "deal", recordId: existing.id }],
      });
    }
    if (
      behavior.notifyDealAssigned &&
      nextOwnerId &&
      nextOwnerId !== existing.ownerId &&
      nextOwnerId !== user.id &&
      user.workspaceId
    ) {
      await prisma.notification.upsert({
        where: { dedupeKey: `deal-assigned:${existing.id}:${nextOwnerId}` },
        create: {
          workspaceId: user.workspaceId,
          userId: nextOwnerId,
          type: "deal_assigned",
          title: `Deal assigned: ${existing.name}`,
          body: `${user.name} assigned this deal to you.`,
          link: `/deals/${existing.id}`,
          dedupeKey: `deal-assigned:${existing.id}:${nextOwnerId}`,
        },
        update: {},
      });
    }
    await audit(user.id, "deal.updated", "deal", existing.id, `Updated deal ${existing.name}`);
    const fresh = await prisma.deal.findUnique({ where: { id: existing.id }, include });
    return c.json({ record: fresh });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.patch("/deals/:id/stage", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const stageId = requiredString(body.stageId, "Stage", 80);
    const result = await changeDealStage({
      dealId: c.req.param("id"),
      stageId,
      userId: user.id,
      lostReason: typeof body.lostReason === "string" ? body.lostReason : null,
      publishEvent: (tx, change) =>
        publishDomainEvent(
          {
            type: "deal.stage_changed",
            aggregateType: "deal",
            aggregateId: change.deal.id,
            payload: {
              name: change.deal.name,
              deal: { id: change.deal.id, name: change.deal.name },
              toStageId: change.deal.stageId,
            },
          },
          { tx },
        ),
    });
    const fresh = await prisma.deal.findUnique({ where: { id: result.deal.id }, include });
    if (result.changed) {
      await audit(user.id, "deal.stage_changed", "deal", result.deal.id, `Moved deal to a new stage`);
    }
    return c.json({ record: fresh, changed: result.changed });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.delete("/deals/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.deal.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That deal could not be found.");
    await prisma.deal.update({ where: { id: existing.id }, data: { deletedAt: new Date(), userModified: true } });
    await audit(user.id, "deal.deleted", "deal", existing.id, `Deleted deal ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

deals.post("/deals/bulk", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const ids = idList(body.ids);
    const action = requiredString(body.action, "Action", 40);
    const payload = (body.payload ?? {}) as Record<string, unknown>;

    if (action === "assign") {
      const ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.deal.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { ownerId, userModified: true },
      });
      await audit(user.id, "deal.bulk_assigned", "deal", null, `Assigned ${result.count} deals`);
      return c.json({ updated: result.count });
    }
    if (action === "edit") {
      const data: Record<string, unknown> = { userModified: true };
      if (payload.priority !== undefined) data.priority = enumValue(payload.priority, PRIORITIES, "Priority");
      if (payload.ownerId !== undefined) data.ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.deal.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: data as Prisma.DealUpdateManyMutationInput,
      });
      await audit(user.id, "deal.bulk_edited", "deal", null, `Edited ${result.count} deals`);
      return c.json({ updated: result.count });
    }
    if (action === "delete") {
      const result = await prisma.deal.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { deletedAt: new Date(), userModified: true },
      });
      await audit(user.id, "deal.bulk_deleted", "deal", null, `Deleted ${result.count} deals`);
      return c.json({ deleted: result.count });
    }
    return jsonError(c, 400, "Unsupported bulk action.");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default deals;
