import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { audit } from "../services/recordWrite";
import { optionalString, requiredString } from "../lib/validate";

const templates = new Hono();

templates.get("/templates", async (c) => {
  try {
    await requireUser(c);
    const rows = await prisma.emailTemplate.findMany({
      orderBy: [{ category: "asc" }, { name: "asc" }],
      include: { owner: { select: { id: true, name: true } } },
    });
    return c.json({ templates: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

templates.get("/templates/:id", async (c) => {
  try {
    await requireUser(c);
    const template = await prisma.emailTemplate.findUnique({ where: { id: c.req.param("id") } });
    if (!template) return jsonError(c, 404, "That template could not be found.");
    return c.json({ template });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

templates.post("/templates", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const created = await prisma.emailTemplate.create({
      data: {
        name: requiredString(body.name, "Template name", 140),
        subject: requiredString(body.subject, "Subject", 300),
        body: requiredString(body.body, "Body", 20000),
        category: optionalString(body.category, "Category", 80) ?? "General",
        ownerId: user.id,
      },
    });
    await audit(user.id, "template.created", "template", created.id, `Created template ${created.name}`);
    return c.json({ template: created }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

templates.patch("/templates/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailTemplate.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That template could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const updated = await prisma.emailTemplate.update({
      where: { id: existing.id },
      data: {
        name: body.name !== undefined ? requiredString(body.name, "Template name", 140) : undefined,
        subject: body.subject !== undefined ? requiredString(body.subject, "Subject", 300) : undefined,
        body: body.body !== undefined ? requiredString(body.body, "Body", 20000) : undefined,
        category: body.category !== undefined ? optionalString(body.category, "Category", 80) ?? "General" : undefined,
      },
    });
    await audit(user.id, "template.updated", "template", existing.id, `Updated template ${updated.name}`);
    return c.json({ template: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

templates.delete("/templates/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailTemplate.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That template could not be found.");
    await prisma.emailTemplate.delete({ where: { id: existing.id } });
    await audit(user.id, "template.deleted", "template", existing.id, `Deleted template ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default templates;
