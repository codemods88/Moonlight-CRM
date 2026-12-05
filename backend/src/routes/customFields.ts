import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser, requireWorkspace } from "../lib/http";
import { boolValue, enumValue, optionalString, requiredString } from "../lib/validate";
import { audit } from "../services/recordWrite";

const customFields = new Hono();
const OBJECT_TYPES = ["contact", "company", "deal", "ticket"] as const;
const FIELD_TYPES = ["text", "number", "date", "select", "boolean"] as const;

function parseObject(value: unknown) {
  return enumValue(value, OBJECT_TYPES, "Record type");
}

function serialize(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Custom fields must be an object.");
  return JSON.stringify(value);
}

function parseTags(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Tags must be a list.");
  return JSON.stringify(
    [...new Set(value.map((tag) => String(tag).trim()).filter(Boolean))]
      .slice(0, 30)
      .map((tag) => tag.slice(0, 40)),
  );
}

customFields.get("/custom-fields", async (c) => {
  try {
    await requireUser(c);
    const objectType = parseObject(c.req.query("objectType") ?? "contact");
    const rows = await prisma.customField.findMany({
      where: { objectType },
      orderBy: [{ createdAt: "asc" }],
    });
    return c.json({ fields: rows.map((row) => ({ ...row, options: row.options ? JSON.parse(row.options) : [] })) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

customFields.post("/custom-fields", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const objectType = parseObject(body.objectType);
    const label = requiredString(body.label, "Field label", 80);
    const type = enumValue(body.type ?? "text", FIELD_TYPES, "Field type");
    const key = (optionalString(body.key, "Field key", 40) ?? label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!key) return jsonError(c, 400, "Enter a valid field key.");
    const options = Array.isArray(body.options) ? JSON.stringify(body.options.map(String).slice(0, 50)) : null;
    const field = await prisma.customField.create({
      data: { objectType, key, label, type, options, required: boolValue(body.required, false) } as never,
    });
    await audit(user.id, "custom_field.created", "custom_field", field.id, `Created custom field ${label}`, {
      objectType,
      key,
      type,
    });
    return c.json({ field: { ...field, options: options ? JSON.parse(options) : [] } }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

customFields.patch("/custom-fields/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.customField.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That custom field could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Record<string, unknown> = {};
    if (body.label !== undefined) data.label = requiredString(body.label, "Field label", 80);
    if (body.type !== undefined) data.type = enumValue(body.type, FIELD_TYPES, "Field type");
    if (body.required !== undefined) data.required = boolValue(body.required, false);
    if (body.options !== undefined) data.options = Array.isArray(body.options) ? JSON.stringify(body.options.map(String).slice(0, 50)) : null;
    const field = await prisma.customField.update({ where: { id: existing.id }, data });
    await audit(user.id, "custom_field.updated", "custom_field", field.id, `Updated custom field ${field.label}`, {
      objectType: field.objectType,
      key: field.key,
      fields: Object.keys(data),
    });
    return c.json({ field: { ...field, options: field.options ? JSON.parse(field.options) : [] } });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

customFields.delete("/custom-fields/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.customField.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That custom field could not be found.");
    await prisma.customField.delete({ where: { id: existing.id } });
    await audit(user.id, "custom_field.deleted", "custom_field", existing.id, `Deleted custom field ${existing.label}`, {
      objectType: existing.objectType,
      key: existing.key,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

async function recordMeta(objectType: string, id: string) {
  if (objectType === "contact") {
    const row = await prisma.contact.findUnique({ where: { id }, select: { tags: true, customFields: true, leadScore: true } });
    return row;
  }
  if (objectType === "company") {
    const row = await prisma.company.findUnique({ where: { id }, select: { tags: true, customFields: true, leadScore: true } });
    return row;
  }
  if (objectType === "deal") {
    const row = await prisma.deal.findUnique({ where: { id }, select: { tags: true, customFields: true } });
    return row ? { ...row, leadScore: 0 } : null;
  }
  if (objectType === "ticket") {
    const row = await prisma.ticket.findUnique({ where: { id }, select: { tags: true, customFields: true } });
    return row ? { ...row, leadScore: 0 } : null;
  }
  return null;
}

customFields.get("/records/:objectType/:id/meta", async (c) => {
  try {
    await requireUser(c);
    const objectType = parseObject(c.req.param("objectType"));
    const row = await recordMeta(objectType, c.req.param("id"));
    if (!row) return jsonError(c, 404, "That record could not be found.");
    return c.json({
      meta: {
        tags: row.tags ? JSON.parse(row.tags) : [],
        customFields: row.customFields ? JSON.parse(row.customFields) : {},
        leadScore: row.leadScore,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

customFields.patch("/records/:objectType/:id/meta", async (c) => {
  try {
    await requireUser(c);
    const objectType = parseObject(c.req.param("objectType"));
    const body = await c.req.json().catch(() => ({}));
    const data: Record<string, unknown> = {};
    if (body.tags !== undefined) data.tags = parseTags(body.tags);
    if (body.customFields !== undefined) data.customFields = serialize(body.customFields);
    if (objectType === "contact" && body.leadScore !== undefined) {
      const score = Number(body.leadScore);
      if (!Number.isFinite(score)) return jsonError(c, 400, "Lead score must be a number.");
      data.leadScore = Math.max(0, Math.min(100, Math.round(score)));
    }
    const id = c.req.param("id");
    if (objectType === "contact") await prisma.contact.update({ where: { id }, data });
    else if (objectType === "company") await prisma.company.update({ where: { id }, data });
    else if (objectType === "deal") await prisma.deal.update({ where: { id }, data });
    else await prisma.ticket.update({ where: { id }, data });
    const row = await recordMeta(objectType, id);
    return c.json({
      meta: {
        tags: row?.tags ? JSON.parse(row.tags) : [],
        customFields: row?.customFields ? JSON.parse(row.customFields) : {},
        leadScore: row?.leadScore ?? 0,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

customFields.post("/contacts/:id/score", async (c) => {
  try {
    await requireWorkspace(c);
    const contact = await prisma.contact.findUnique({
      where: { id: c.req.param("id") },
      include: { primaryCompany: { select: { id: true } } },
    });
    if (!contact) return jsonError(c, 404, "That contact could not be found.");
    const [activities, openDeals, openTickets] = await Promise.all([
      prisma.activity.count({ where: { associations: { some: { recordType: "contact", recordId: contact.id } } } }),
      prisma.deal.count({ where: { primaryContactId: contact.id, deletedAt: null } }),
      prisma.ticket.count({ where: { primaryContactId: contact.id, status: { not: "Closed" }, deletedAt: null } }),
    ]);
    const lifecycle: Record<string, number> = {
      Subscriber: 5,
      Lead: 10,
      "Marketing qualified lead": 20,
      "Sales qualified lead": 35,
      Opportunity: 50,
      Customer: 55,
      Evangelist: 60,
    };
    const status: Record<string, number> = {
      New: 0,
      Open: 8,
      "In progress": 12,
      Connected: 18,
      "Attempted to contact": 6,
      "Open deal": 15,
      "Bad timing": -5,
      Unqualified: -10,
    };
    let score = lifecycle[contact.lifecycleStage] ?? 10;
    score += status[contact.leadStatus] ?? 0;
    if (contact.phone) score += 4;
    if (contact.title) score += 4;
    if (contact.primaryCompany) score += 6;
    if (activities > 0) score += Math.min(12, activities);
    if (openDeals > 0) score += 8;
    if (openTickets > 0) score -= 6;
    if (contact.lastActivityAt && Date.now() - contact.lastActivityAt.getTime() < 30 * 86400000) score += 8;
    score = Math.max(0, Math.min(100, Math.round(score)));
    const updated = await prisma.contact.update({ where: { id: contact.id }, data: { leadScore: score } });
    return c.json({ leadScore: updated.leadScore });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default customFields;
