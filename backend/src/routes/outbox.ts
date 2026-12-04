import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireAdmin, requireUser } from "../lib/http";
import { queueEmail } from "../services/emailOutbox";
import { requiredString } from "../lib/validate";

const outbox = new Hono();

outbox.get("/outbox", async (c) => {
  try {
    await requireUser(c);
    const status = c.req.query("status");
    const rows = await prisma.emailOutbox.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return c.json({
      emails: rows,
      counts: {
        queued: await prisma.emailOutbox.count({ where: { status: "queued" } }),
        sent: await prisma.emailOutbox.count({ where: { status: "sent" } }),
        discarded: await prisma.emailOutbox.count({ where: { status: "discarded" } }),
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.post("/outbox", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const email = await queueEmail({
      toEmail: requiredString(body.toEmail, "Recipient", 200),
      subject: requiredString(body.subject, "Subject", 200),
      body: requiredString(body.body, "Message", 10000),
      kind: "manual",
      contactId: body.contactId ? String(body.contactId) : null,
      createdById: user.id,
    });
    return c.json({ email }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.patch("/outbox/:id", async (c) => {
  try {
    await requireAdmin(c);
    const existing = await prisma.emailOutbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That queued email could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const status = String(body.status ?? "");
    if (!["queued", "sent", "discarded", "failed"].includes(status)) {
      return jsonError(c, 400, "Choose a valid outbox status.");
    }
    const email = await prisma.emailOutbox.update({
      where: { id: existing.id },
      data: { status, sentAt: status === "sent" ? new Date() : null },
    });
    return c.json({ email });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default outbox;
