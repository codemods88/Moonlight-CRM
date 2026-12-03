import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { HttpError, handleRouteError, jsonError, requireUser } from "../lib/http";

const views = new Hono();

const OBJECT_TYPES = ["contact", "company", "deal", "ticket", "task"];

function validateObjectType(value: unknown): string {
  if (typeof value !== "string" || !OBJECT_TYPES.includes(value)) {
    throw new HttpError(400, "Unknown object type for saved view.");
  }
  return value;
}

views.get("/saved-views", async (c) => {
  await requireUser(c);
  const objectType = c.req.query("objectType");
  const rows = await prisma.savedView.findMany({
    where: objectType ? { objectType } : undefined,
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  return c.json({
    views: rows.map((view) => ({
      ...view,
      filters: view.filters,
      columns: view.columns ? JSON.parse(view.columns) : null,
      columnOrder: view.columnOrder ? JSON.parse(view.columnOrder) : null,
    })),
  });
});

function viewPayload(body: Record<string, unknown>, objectType: string) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new HttpError(400, "Give the view a name.");
  return {
    objectType,
    name: name.slice(0, 80),
    filters: JSON.stringify(Array.isArray(body.filters) ? body.filters : []),
    sort: typeof body.sort === "string" ? body.sort : "createdAt",
    dir: body.dir === "desc" ? "desc" : "asc",
    columns: JSON.stringify(Array.isArray(body.columns) ? body.columns : []),
    columnOrder: JSON.stringify(
      Array.isArray(body.columnOrder) ? body.columnOrder : Array.isArray(body.columns) ? body.columns : [],
    ),
  };
}

views.post("/saved-views", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const objectType = validateObjectType(body.objectType);
    const data = viewPayload(body, objectType);
    const created = await prisma.savedView.create({ data: { ...data, ownerId: user.id } });
    return c.json({ view: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

views.patch("/saved-views/:id", async (c) => {
  try {
    await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const existing = await prisma.savedView.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That saved view no longer exists.");
    const data = viewPayload(body, existing.objectType);
    const updated = await prisma.savedView.update({ where: { id: existing.id }, data });
    return c.json({ view: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

views.post("/saved-views/:id/duplicate", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.savedView.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That saved view no longer exists.");
    const duplicate = await prisma.savedView.create({
      data: {
        objectType: existing.objectType,
        name: `${existing.name} copy`.slice(0, 80),
        filters: existing.filters,
        sort: existing.sort,
        dir: existing.dir,
        columns: existing.columns,
        columnOrder: existing.columnOrder,
        ownerId: user.id,
      },
    });
    return c.json({ view: duplicate }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

views.delete("/saved-views/:id", async (c) => {
  try {
    await requireUser(c);
    const existing = await prisma.savedView.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That saved view no longer exists.");
    if (existing.isDefault) return jsonError(c, 400, "The default view cannot be deleted.");
    await prisma.savedView.delete({ where: { id: existing.id } });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default views;
