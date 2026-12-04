import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireUser } from "../lib/http";
import { audit, ensureUser } from "../services/recordWrite";
import { createActivity } from "../services/activity";
import { publishWorkspaceEvent } from "../lib/events";
import { enumValue, optionalString, requiredString } from "../lib/validate";
import { getWorkspaceBehavior } from "../lib/workspaceBehavior";

const conversations = new Hono();

conversations.get("/conversations", async (c) => {
  try {
    const { user } = await requireUser(c);
    const folder = c.req.query("folder") ?? "all";
    const q = (c.req.query("q") ?? "").trim();
    const sort = c.req.query("sort") === "oldest" ? "asc" : "desc";

    const where: Prisma.ConversationWhereInput = {};
    if (folder === "unassigned") where.assigneeId = null;
    if (folder === "assigned") where.assigneeId = { not: null };
    if (folder === "mine") where.assigneeId = user.id;
    if (folder === "following") where.assigneeId = user.id;
    if (folder === "open") where.status = "open";
    if (folder === "closed") where.status = "closed";
    if (folder === "unread") where.unread = true;
    if (q) {
      where.OR = [
        { subject: { contains: q } },
        { contact: { firstName: { contains: q } } },
        { contact: { lastName: { contains: q } } },
      ];
    }

    const rows = await prisma.conversation.findMany({
      where,
      include: {
        contact: { select: { id: true, firstName: true, lastName: true, email: true } },
        assignee: { select: { id: true, name: true, image: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1 },
      },
      orderBy: [{ lastMessageAt: sort }],
      take: 100,
    });

    const counts = await Promise.all(
      ["all", "unassigned", "mine", "open", "closed", "unread"].map(async (key) => {
        const countWhere: Prisma.ConversationWhereInput =
          key === "all"
            ? {}
            : key === "unassigned"
              ? { assigneeId: null }
              : key === "mine"
                ? { assigneeId: user.id }
                : key === "unread"
                  ? { unread: true }
                  : { status: key };
        return [key, await prisma.conversation.count({ where: countWhere })] as const;
      }),
    );

    return c.json({
      conversations: rows.map((row) => ({
        id: row.id,
        subject: row.subject,
        channel: row.channel,
        status: row.status,
        unread: row.unread,
        lastMessageAt: row.lastMessageAt,
        contact: row.contact,
        assignee: row.assignee,
        preview: row.messages[0]?.body.slice(0, 140) ?? "",
        previewDirection: row.messages[0]?.direction ?? "inbound",
      })),
      counts: Object.fromEntries(counts),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.get("/conversations/:id", async (c) => {
  try {
    await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      include: {
        contact: {
          include: {
            primaryCompany: { select: { id: true, name: true, city: true } },
            primaryDeal: {
              where: { deletedAt: null },
              select: { id: true, name: true, amount: true, stage: { select: { name: true } } },
              take: 5,
            },
            tickets: {
              include: { ticket: { select: { id: true, name: true, status: true } } },
              take: 5,
            },
          },
        },
        assignee: { select: { id: true, name: true, image: true } },
        messages: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    return c.json({ conversation });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.patch("/conversations/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const existing = await prisma.conversation.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That conversation could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: Prisma.ConversationUpdateInput = { userModified: true };
    let nextAssigneeId: string | undefined;
    if (body.status !== undefined) data.status = enumValue(body.status, ["open", "closed"] as const, "Status");
    if (body.assigneeId !== undefined) {
      nextAssigneeId =
        body.assigneeId === null || body.assigneeId === ""
          ? undefined
          : await ensureUser(String(body.assigneeId));
      data.assignee = nextAssigneeId
        ? { connect: { id: nextAssigneeId } }
        : { disconnect: true };
    }
    if (body.unread !== undefined) data.unread = Boolean(body.unread);
    const updated = await prisma.conversation.update({
      where: { id: existing.id },
      data,
      include: { contact: { select: { id: true, firstName: true, lastName: true } }, assignee: { select: { id: true, name: true } } },
    });
    if (
      behavior.notifyInbox &&
      nextAssigneeId &&
      nextAssigneeId !== existing.assigneeId &&
      nextAssigneeId !== user.id &&
      user.workspaceId
    ) {
      await prisma.notification.upsert({
        where: { dedupeKey: `conversation-assigned:${existing.id}:${nextAssigneeId}` },
        create: {
          workspaceId: user.workspaceId,
          userId: nextAssigneeId,
          type: "conversation_assigned",
          title: `Conversation assigned: ${existing.subject}`,
          body: `${user.name} assigned this conversation to you.`,
          link: `/inbox?conversation=${existing.id}`,
          dedupeKey: `conversation-assigned:${existing.id}:${nextAssigneeId}`,
        },
        update: {},
      });
    }
    await audit(user.id, "conversation.updated", "conversation", existing.id, `Updated conversation ${existing.subject}`);
    return c.json({ conversation: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.post("/conversations/:id/read", async (c) => {
  try {
    await requireUser(c);
    const existing = await prisma.conversation.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That conversation could not be found.");
    await prisma.conversation.update({ where: { id: existing.id }, data: { unread: false } });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

conversations.post("/conversations/:id/messages", async (c) => {
  try {
    const { user } = await requireUser(c);
    const conversation = await prisma.conversation.findUnique({
      where: { id: c.req.param("id") },
      include: { contact: { select: { id: true, firstName: true, lastName: true, companyId: true } } },
    });
    if (!conversation) return jsonError(c, 404, "That conversation could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const kind = enumValue(body.kind ?? "email", ["email", "comment"] as const, "Message type");
    const text = requiredString(body.body, "Message", 10000);
    const message = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: "outbound",
        kind,
        body: text,
        authorName: user.name,
        authorId: user.id,
      },
    });
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: new Date(),
        unread: false,
        status: "open",
        userModified: true,
      },
    });

    // Every reply is logged on the associated contact timeline. No email is sent.
    const associations: { recordType: "contact" | "company"; recordId: string }[] = [
      { recordType: "contact", recordId: conversation.contactId },
    ];
    if (conversation.contact.companyId) {
      associations.push({ recordType: "company", recordId: conversation.contact.companyId });
    }
    await createActivity({
      type: kind === "comment" ? "note" : "email",
      title: kind === "comment" ? "Internal comment" : `Reply: ${conversation.subject}`,
      subject: kind === "comment" ? null : conversation.subject,
      body: text,
      direction: "outbound",
      ownerId: user.id,
      meta: { conversationId: conversation.id, channel: conversation.channel, delivery: "logged-only", internal: kind === "comment" },
      associations,
    });
    await audit(user.id, "conversation.replied", "conversation", conversation.id, `Replied to ${conversation.subject}`);
    return c.json({ message }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default conversations;
