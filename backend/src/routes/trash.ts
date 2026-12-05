import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireAdmin, requireUser } from "../lib/http";
import { enumValue } from "../lib/validate";
import { audit } from "../services/recordWrite";

const trash = new Hono();
const TYPES = ["contact", "company", "deal", "ticket"] as const;

function idsFrom(body: unknown): string[] {
  const value = (body as { ids?: unknown })?.ids;
  if (!Array.isArray(value) || !value.length) throw new Error("Select at least one record.");
  return [...new Set(value.map(String))].slice(0, 500);
}

trash.get("/trash", async (c) => {
  try {
    await requireUser(c);
    const objectType = c.req.query("objectType");
    const type = objectType ? enumValue(objectType, TYPES, "Record type") : null;
    const rows = [];
    if (!type || type === "contact") {
      rows.push(
        ...(await prisma.contact.findMany({
          where: { deletedAt: { not: null } },
          select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
          orderBy: { deletedAt: "desc" },
          take: 200,
        })).map((row) => ({ ...row, objectType: "contact", name: `${row.firstName} ${row.lastName}` })),
      );
    }
    if (!type || type === "company") {
      rows.push(
        ...(await prisma.company.findMany({
          where: { deletedAt: { not: null } },
          select: { id: true, name: true, domain: true, deletedAt: true },
          orderBy: { deletedAt: "desc" },
          take: 200,
        })).map((row) => ({ ...row, objectType: "company" })),
      );
    }
    if (!type || type === "deal") {
      rows.push(
        ...(await prisma.deal.findMany({
          where: { deletedAt: { not: null } },
          select: { id: true, name: true, amount: true, deletedAt: true },
          orderBy: { deletedAt: "desc" },
          take: 200,
        })).map((row) => ({ ...row, objectType: "deal" })),
      );
    }
    if (!type || type === "ticket") {
      rows.push(
        ...(await prisma.ticket.findMany({
          where: { deletedAt: { not: null } },
          select: { id: true, name: true, status: true, deletedAt: true },
          orderBy: { deletedAt: "desc" },
          take: 200,
        })).map((row) => ({ ...row, objectType: "ticket" })),
      );
    }
    rows.sort((a, b) => new Date(b.deletedAt ?? 0).getTime() - new Date(a.deletedAt ?? 0).getTime());
    return c.json({ rows: rows.slice(0, 200) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

trash.post("/trash/restore", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const objectType = enumValue(body.objectType, TYPES, "Record type");
    const ids = idsFrom(body);
    let restored = 0;
    if (objectType === "contact") restored = (await prisma.contact.updateMany({ where: { id: { in: ids }, deletedAt: { not: null } }, data: { deletedAt: null, userModified: true } })).count;
    else if (objectType === "company") restored = (await prisma.company.updateMany({ where: { id: { in: ids }, deletedAt: { not: null } }, data: { deletedAt: null, userModified: true } })).count;
    else if (objectType === "deal") restored = (await prisma.deal.updateMany({ where: { id: { in: ids }, deletedAt: { not: null } }, data: { deletedAt: null, userModified: true } })).count;
    else restored = (await prisma.ticket.updateMany({ where: { id: { in: ids }, deletedAt: { not: null } }, data: { deletedAt: null, userModified: true } })).count;
    await audit(
      user.id,
      "record.restored",
      objectType,
      null,
      `Restored ${restored} ${objectType}(s) from trash`,
      { objectType, count: restored, ids: ids.slice(0, 50) },
    );
    return c.json({ restored });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

trash.delete("/trash", async (c) => {
  try {
    await requireAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const objectType = enumValue(body.objectType, TYPES, "Record type");
    const ids = idsFrom(body);
    let deleted = 0;
    if (objectType === "contact") deleted = (await prisma.contact.deleteMany({ where: { id: { in: ids }, deletedAt: { not: null } } })).count;
    else if (objectType === "company") deleted = (await prisma.company.deleteMany({ where: { id: { in: ids }, deletedAt: { not: null } } })).count;
    else if (objectType === "deal") deleted = (await prisma.deal.deleteMany({ where: { id: { in: ids }, deletedAt: { not: null } } })).count;
    else deleted = (await prisma.ticket.deleteMany({ where: { id: { in: ids }, deletedAt: { not: null } } })).count;
    return c.json({ deleted });
  } catch (error) {
    if (/foreign key|constraint/i.test(error instanceof Error ? error.message : "")) {
      return jsonError(c, 409, "This record is still referenced by other data and cannot be permanently deleted.");
    }
    return handleRouteError(c, error);
  }
});

export default trash;
