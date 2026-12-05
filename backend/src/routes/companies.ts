import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import {applyIdFilter, buildFilterClauses, getListContext, simple, type FieldHandler } from "../lib/list";
import { csvResponse, toCsv } from "../lib/csv";

import { audit, ensureUser } from "../services/recordWrite";
import { companySummary } from "../services/summary";
import { createActivity, getTimeline } from "../services/activity";
import {
  boolValue,
  enumValue,
  idList,
  intValue,
  optionalString,
  phoneNumber,
  requiredString,
} from "../lib/validate";

const companies = new Hono();

const FILTERS: Record<string, FieldHandler> = {
  ownerId: simple("ownerId"),
  industry: simple("industry"),
  city: simple("city"),
  createdAt: simple("createdAt", (value) => new Date(value)),
};

function sortClause(sort: string, dir: "asc" | "desc") {
  const field = {
    name: { name: dir },
    owner: { owner: { name: dir } },
    createDate: { createdAt: dir },
    phone: { phone: dir },
    lastActivity: { lastActivityAt: dir },
    city: { city: dir },
    industry: { industry: dir },
    contacts: { contacts: { _count: dir } },
  }[sort] ?? { createdAt: dir };
  return [field, { id: dir }];
}

async function buildWhere(context: Awaited<ReturnType<typeof getListContext>>) {
  const clauses = buildFilterClauses(context.filters, FILTERS, context.userId);
  if (context.search) {
    const search = context.search.trim();
    const matches: Record<string, unknown>[] = [
        { name: { contains: search } },
        { domain: { contains: search } },
        { city: { contains: search } },
        { industry: { contains: search } },
        { phone: { contains: search } },
    ];
    const tokens = search.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      matches.push({
        AND: tokens.map((token) => ({
          OR: [
            { name: { contains: token } },
            { domain: { contains: token } },
            { city: { contains: token } },
            { industry: { contains: token } },
          ],
        })),
      });
    }
    clauses.push({ OR: matches });
  }
  return { deletedAt: null, AND: clauses } as Prisma.CompanyWhereInput;
}

const include = {
  owner: { select: { id: true, name: true, image: true } },
  _count: { select: { contacts: true, deals: true, tickets: true } },
} satisfies Prisma.CompanyInclude;

companies.get("/companies", async (c) => {
  try {
    const context = await getListContext(c, "company", { sort: "name", dir: "asc" });
    const where = await buildWhere(context);
    const [rows, total] = await Promise.all([
      prisma.company.findMany({
        where,
        include,
        orderBy: sortClause(context.sort, context.dir) as Prisma.CompanyOrderByWithRelationInput[],
        skip: context.skip,
        take: context.take,
      }),
      prisma.company.count({ where }),
    ]);
    return c.json({ rows, total, page: context.page, pageSize: context.pageSize, sort: context.sort, dir: context.dir });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.get("/companies/export", async (c) => {
  try {
    const context = await getListContext(c, "company", { sort: "name", dir: "asc" });
    const where = applyIdFilter(await buildWhere(context), c.req.query("ids"));
    // Exports are intentionally capped so a single instance cannot be asked for an unbounded response.
    const rows = await prisma.company.findMany({
      where,
      include,
      orderBy: sortClause(context.sort, context.dir) as Prisma.CompanyOrderByWithRelationInput[],
      take: 10000,
    });
    await audit(context.userId, "company.exported", "company", null, `Exported ${rows.length} companies`, {
      format: "csv",
      ids: Boolean(c.req.query("ids")),
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        { key: "name", label: "Company name" },
        { key: "owner", label: "Owner" },
        { key: "domain", label: "Domain" },
        { key: "phone", label: "Phone" },
        { key: "city", label: "City" },
        { key: "industry", label: "Industry" },
        { key: "contacts", label: "Contacts" },
        { key: "createdAt", label: "Created" },
      ],
      rows.map((row) => ({
        name: row.name,
        owner: row.owner.name,
        domain: row.domain,
        phone: row.phone,
        city: row.city,
        industry: row.industry,
        contacts: row._count.contacts,
        createdAt: row.createdAt.toISOString(),
      })),
    );
    return csvResponse(csv, `moonlight-companies-${stamp}.csv`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.post("/companies", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Company name", 140);
    const ownerId = await ensureUser(body.ownerId ?? user.id);
    const domain = optionalString(body.domain, "Website", 140) ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.example`;
    const created = await prisma.company.create({
      data: {
        name,
        domain,
        phone: phoneNumber(body.phone),
        industry: optionalString(body.industry, "Industry", 80) ?? "Retail",
        city: optionalString(body.city, "City", 80) ?? "Sacramento",
        state: optionalString(body.state, "State", 40) ?? "CA",
        description: optionalString(body.description, "Description", 1000),
        employeeCount: body.employeeCount !== undefined && body.employeeCount !== "" ? intValue(body.employeeCount, "Employees", 0, 100000) : null,
        ownerId,
      },
      include,
    });
    await audit(user.id, "company.created", "company", created.id, `Created company ${created.name}`);
    return c.json({ record: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.get("/companies/:id", async (c) => {
  try {
    await requireUser(c);
    const company = await prisma.company.findFirst({
      where: { id: c.req.param("id"), deletedAt: null },
      include: {
        ...include,
        contacts: {
          include: {
            contact: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                title: true,
                lifecycleStage: true,
                leadStatus: true,
              },
            },
          },
          take: 50,
        },
        deals: {
          include: {
            deal: { include: { stage: { select: { id: true, name: true, probability: true } }, owner: { select: { id: true, name: true } } } },
          },
          take: 30,
        },
        tickets: {
          include: { ticket: { select: { id: true, name: true, status: true, priority: true } } },
          take: 30,
        },
      },
    });
    if (!company) return jsonError(c, 404, "That company could not be found.");
    const [activities, summary] = await Promise.all([
      getTimeline({ recordType: "company", recordId: company.id }),
      companySummary(company.id),
    ]);
    return c.json({ record: company, activities, ...summary });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.patch("/companies/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.company.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That company could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.CompanyUpdateInput = { userModified: true };
    if (body.name !== undefined) data.name = requiredString(body.name, "Company name", 140);
    if (body.domain !== undefined) data.domain = optionalString(body.domain, "Website", 140) ?? existing.domain;
    if (body.phone !== undefined) data.phone = phoneNumber(body.phone);
    if (body.industry !== undefined) data.industry = optionalString(body.industry, "Industry", 80) ?? "Retail";
    if (body.city !== undefined) data.city = optionalString(body.city, "City", 80) ?? "Sacramento";
    if (body.state !== undefined) data.state = optionalString(body.state, "State", 40) ?? "CA";
    if (body.description !== undefined) data.description = optionalString(body.description, "Description", 1000);
    if (body.employeeCount !== undefined) {
      data.employeeCount =
        body.employeeCount === "" || body.employeeCount === null ? null : intValue(body.employeeCount, "Employees", 0, 100000);
    }
    if (body.ownerId !== undefined) data.owner = { connect: { id: await ensureUser(body.ownerId) } };
    await prisma.company.update({ where: { id: existing.id }, data });
    const companyFields = ["name", "domain", "phone", "industry", "city", "state", "description", "employeeCount", "ownerId"].filter(
      (field) => body[field] !== undefined,
    );
    if (companyFields.length) {
      await createActivity({
        type: "note",
        title: "Company details updated",
        body: `Updated ${companyFields.join(", ")} on ${existing.name}.`,
        ownerId: user.id,
        associations: [{ recordType: "company", recordId: existing.id }],
      });
    }
    await audit(user.id, "company.updated", "company", existing.id, `Updated company ${existing.name}`);
    const fresh = await prisma.company.findUnique({ where: { id: existing.id }, include });
    return c.json({ record: fresh });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.delete("/companies/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.company.findFirst({ where: { id: c.req.param("id"), deletedAt: null } });
    if (!existing) return jsonError(c, 404, "That company could not be found.");
    await prisma.$transaction([
      prisma.contact.updateMany({ where: { companyId: existing.id }, data: { companyId: null } }),
      prisma.company.update({ where: { id: existing.id }, data: { deletedAt: new Date(), userModified: true } }),
    ]);
    await audit(user.id, "company.deleted", "company", existing.id, `Deleted company ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

companies.post("/companies/bulk", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const ids = idList(body.ids);
    const action = requiredString(body.action, "Action", 40);
    const payload = (body.payload ?? {}) as Record<string, unknown>;

    if (action === "assign") {
      const ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.company.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { ownerId, userModified: true },
      });
      await audit(user.id, "company.bulk_assigned", "company", null, `Assigned ${result.count} companies`);
      return c.json({ updated: result.count });
    }
    if (action === "edit") {
      const data: Record<string, unknown> = { userModified: true };
      if (payload.industry !== undefined) data.industry = optionalString(payload.industry, "Industry", 80) ?? "Retail";
      if (payload.city !== undefined) data.city = optionalString(payload.city, "City", 80) ?? "Sacramento";
      if (payload.ownerId !== undefined) data.ownerId = await ensureUser(payload.ownerId as string);
      const result = await prisma.company.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: data as Prisma.CompanyUpdateManyMutationInput,
      });
      await audit(user.id, "company.bulk_edited", "company", null, `Edited ${result.count} companies`);
      return c.json({ updated: result.count });
    }
    if (action === "delete") {
      const result = await prisma.$transaction(async (tx) => {
        await tx.contact.updateMany({ where: { companyId: { in: ids } }, data: { companyId: null } });
        return tx.company.updateMany({
          where: { id: { in: ids }, deletedAt: null },
          data: { deletedAt: new Date(), userModified: true },
        });
      });
      await audit(user.id, "company.bulk_deleted", "company", null, `Deleted ${result.count} companies`);
      return c.json({ deleted: result.count });
    }
    return jsonError(c, 400, "Unsupported bulk action.");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default companies;
