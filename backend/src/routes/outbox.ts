import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireUser } from "../lib/http";
import { queueEmail } from "../services/emailOutbox";
import { sendOutboxEmail } from "../services/mailboxSender";
import { mailboxIdsForLevel, requireMailboxAccess, resolveSendableMailbox } from "../lib/mailboxAccess";
import { emailAddress, requiredString } from "../lib/validate";

const outbox = new Hono();

outbox.get("/outbox", async (c) => {
  try {
    const { user } = await requireUser(c);
    const status = c.req.query("status");
    const outboxMailboxes = await mailboxIdsForLevel(user, "reply");
    const scope = outboxMailboxes
      ? { AND: [{ OR: [{ mailboxId: null }, { mailboxId: { in: outboxMailboxes } }] }] }
      : {};
    const rows = await prisma.emailOutbox.findMany({
      where: { ...scope, ...(status ? { status } : {}) },
      include: { mailbox: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const counts = await Promise.all(
      ["queued", "sending", "sent", "failed", "discarded"].map(async (key) => [
        key,
        await prisma.emailOutbox.count({ where: { ...scope, status: key } }),
      ] as const),
    );
    return c.json({ emails: rows, counts: Object.fromEntries(counts) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.post("/outbox", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const idempotencyKey = String(c.req.header("Idempotency-Key") ?? body.dedupeKey ?? "")
      .trim()
      .slice(0, 120);
    const requestedMailboxId = body.mailboxId ? String(body.mailboxId) : null;
    const mailbox = await resolveSendableMailbox(user, requestedMailboxId);
    if (requestedMailboxId && !mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    if (!mailbox && user.role !== "super_admin") {
      return jsonError(c, 403, "No mailbox is assigned to you. Ask a Super Admin for access.");
    }
    const email = await queueEmail({
      toEmail: emailAddress(body.toEmail),
      mailboxId: mailbox?.id ?? null,
      subject: requiredString(body.subject, "Subject", 200),
      body: requiredString(body.body, "Message", 10000),
      kind: "manual",
      contactId: body.contactId ? String(body.contactId) : null,
      createdById: user.id,
      dedupeKey: idempotencyKey ? `manual-outbox:${user.id}:${idempotencyKey}` : null,
    });
    return c.json({ email }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

outbox.post("/outbox/:id/send", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailOutbox.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, mailboxId: true, status: true },
    });
    if (!existing) return jsonError(c, 404, "That queued email could not be found.");
    if (existing.mailboxId) {
      await requireMailboxAccess(user, existing.mailboxId, existing.status === "failed" ? "manage" : "reply");
    } else if (user.role !== "super_admin" && user.role !== "admin") {
      return jsonError(c, 403, "You do not have permission to send that email.");
    }
    const email = await sendOutboxEmail(existing.id);
    if (!email) return jsonError(c, 404, "That queued email could not be found.");
    return c.json({ email });
  } catch (error) {
    if (error instanceof HttpError) return handleRouteError(c, error);
    if (error instanceof Error) return jsonError(c, 400, error.message);
    return handleRouteError(c, error);
  }
});

outbox.patch("/outbox/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const existing = await prisma.emailOutbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That queued email could not be found.");
    if (existing.mailboxId) {
      await requireMailboxAccess(user, existing.mailboxId, "manage");
    } else if (user.role !== "super_admin" && user.role !== "admin") {
      return jsonError(c, 403, "You do not have permission to update that email.");
    }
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
