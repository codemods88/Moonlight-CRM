import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { isPostgres } from "../lib/database";
import { handleRouteError, requireWorkspace } from "../lib/http";
import { formatWorkspaceMoney, getWorkspaceBehavior } from "../lib/workspaceBehavior";
import { accessibleMailboxIds } from "../lib/mailboxAccess";

const search = new Hono();

search.get("/search", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const { user } = await requireWorkspace(c);
    const behavior = await getWorkspaceBehavior(workspaceId);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1) {
      return c.json({ contacts: [], companies: [], deals: [], tickets: [], messages: [], total: 0 });
    }
    const allowedMailboxes = await accessibleMailboxIds(user);

    let contactIds: string[] | null = null;
    try {
      if (isPostgres()) {
        const hits = await prisma.$queryRawUnsafe<{ contactId: string }[]>(
          `SELECT c.id AS "contactId"
           FROM "Contact" c
           LEFT JOIN "Company" co ON co.id = c."companyId"
           WHERE c."workspaceId" = $1
             AND c."deletedAt" IS NULL
             AND (to_tsvector('simple', coalesce(c."firstName", '') || ' ' || coalesce(c."lastName", '') || ' ' || coalesce(c.email, ''))
                    @@ websearch_to_tsquery('simple', $2)
                  OR co.name ILIKE $3)
           LIMIT 20`,
          workspaceId,
          q,
          `%${q}%`,
        );
        contactIds = hits.map((row) => row.contactId);
      } else {
        const match = q
          .split(/\s+/)
          .map((token) => token.replace(/["*]/g, ""))
          .filter(Boolean)
          .map((token) => `"${token}"*`)
          .join(" ");
        if (match) {
          const hits = await prisma.$queryRawUnsafe<{ contactId: string }[]>(
            "SELECT contactId FROM ContactFts WHERE ContactFts MATCH ? AND workspaceId = ? LIMIT 20",
            match,
            workspaceId,
          );
          contactIds = hits.map((row) => row.contactId);
        }
      }
    } catch {
      contactIds = null;
    }

    // Message search must respect mailbox access, so hits are filtered by the
    // conversation's mailbox after the index lookup.
    let messageRows: { id: string; conversationId: string; subject: string | null; body: string; direction: string }[] = [];
    try {
      if (isPostgres()) {
        const hits = await prisma.$queryRawUnsafe<{ conversationId: string; id: string }[]>(
          `SELECT m.id, m."conversationId"
           FROM "Message" m
           JOIN "Conversation" c ON c.id = m."conversationId"
           WHERE m."workspaceId" = $1
             AND to_tsvector('simple', coalesce(m."subject", '') || ' ' || m.body || ' ' || coalesce(m."fromEmail", '') || ' ' || coalesce(m."toEmail", ''))
                 @@ websearch_to_tsquery('simple', $2)
           ORDER BY m."createdAt" DESC
           LIMIT 40`,
          workspaceId,
          q,
        );
        messageRows = (await prisma.message.findMany({
          where: { id: { in: hits.map((hit) => hit.id) } },
          include: { conversation: { select: { mailboxId: true } } },
          orderBy: { createdAt: "desc" },
        })).map((row) => ({
          id: row.id,
          conversationId: row.conversationId,
          subject: row.subject,
          body: row.body,
          direction: row.direction,
        }));
        if (allowedMailboxes) {
          const mailboxByConversation = new Map(
            (await prisma.conversation.findMany({
              where: { id: { in: messageRows.map((row) => row.conversationId) } },
              select: { id: true, mailboxId: true },
            })).map((row) => [row.id, row.mailboxId]),
          );
          messageRows = messageRows.filter((row) => {
            const mailboxId = mailboxByConversation.get(row.conversationId) ?? null;
            return !mailboxId || allowedMailboxes.includes(mailboxId);
          });
        }
      } else {
        const match = q
          .split(/\s+/)
          .map((token) => token.replace(/["*]/g, ""))
          .filter(Boolean)
          .map((token) => `"${token}"*`)
          .join(" ");
        if (match) {
          const hits = await prisma.$queryRawUnsafe<{ conversationId: string; messageId: string }[]>(
            `SELECT f.messageId, f.conversationId FROM MessageFts f
             WHERE MessageFts MATCH ? AND f.workspaceId = ?
             LIMIT 40`,
            match,
            workspaceId,
          );
          const conversations = await prisma.conversation.findMany({
            where: { id: { in: [...new Set(hits.map((hit) => hit.conversationId))] } },
            select: { id: true, mailboxId: true },
          });
          const mailboxByConversation = new Map(conversations.map((row) => [row.id, row.mailboxId]));
          const visible = hits.filter((hit) => {
            const mailboxId = mailboxByConversation.get(hit.conversationId) ?? null;
            return !allowedMailboxes || !mailboxId || allowedMailboxes.includes(mailboxId);
          });
          messageRows = (await prisma.message.findMany({
            where: { id: { in: visible.map((hit) => hit.messageId) } },
            orderBy: { createdAt: "desc" },
          })).map((row) => ({
            id: row.id,
            conversationId: row.conversationId,
            subject: row.subject,
            body: row.body,
            direction: row.direction,
          }));
        }
      }
    } catch {
      messageRows = [];
    }

    const [contacts, companies, deals, tickets] = await Promise.all([
      prisma.contact.findMany({
        where: contactIds
          ? { id: { in: contactIds }, deletedAt: null }
          : {
              deletedAt: null,
              OR: [
                { firstName: { contains: q } },
                { lastName: { contains: q } },
                { email: { contains: q } },
                { phone: { contains: q } },
                { primaryCompany: { name: { contains: q } } },
              ],
            },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          lifecycleStage: true,
          primaryCompany: { select: { name: true } },
        },
        take: 5,
        orderBy: { lastActivityAt: "desc" },
      }),
      prisma.company.findMany({
        where: { deletedAt: null, OR: [{ name: { contains: q } }, { city: { contains: q } }, { domain: { contains: q } }] },
        select: { id: true, name: true, city: true, industry: true },
        take: 5,
        orderBy: { name: "asc" },
      }),
      prisma.deal.findMany({
        where: {
          deletedAt: null,
          OR: [
            { name: { contains: q } },
            { primaryContact: { firstName: { contains: q } } },
            { primaryContact: { lastName: { contains: q } } },
            { company: { name: { contains: q } } },
          ],
        },
        select: {
          id: true,
          name: true,
          amount: true,
          stage: { select: { name: true } },
          primaryContact: { select: { firstName: true, lastName: true } },
        },
        take: 5,
        orderBy: { closeDate: "asc" },
      }),
      prisma.ticket.findMany({
        where: {
          deletedAt: null,
          OR: [{ name: { contains: q } }, { category: { contains: q } }, { primaryContact: { lastName: { contains: q } } }],
        },
        select: {
          id: true,
          name: true,
          status: true,
          priority: true,
          primaryContact: { select: { firstName: true, lastName: true } },
        },
        take: 5,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return c.json({
      contacts: contacts.map((contact) => ({
        id: contact.id,
        title: `${contact.firstName} ${contact.lastName}`,
        subtitle: contact.primaryCompany?.name ?? contact.email,
        meta: contact.lifecycleStage,
        href: `/contacts/${contact.id}`,
      })),
      companies: companies.map((company) => ({
        id: company.id,
        title: company.name,
        subtitle: `${company.city} · ${company.industry}`,
        href: `/companies/${company.id}`,
      })),
      deals: deals.map((deal) => ({
        id: deal.id,
        title: deal.name,
        subtitle: `${deal.stage.name} · ${formatWorkspaceMoney(deal.amount, behavior)}`,
        meta: `${deal.primaryContact.firstName} ${deal.primaryContact.lastName}`,
        href: `/deals/${deal.id}`,
      })),
      tickets: tickets.map((ticket) => ({
        id: ticket.id,
        title: ticket.name,
        subtitle: `${ticket.status} · ${ticket.priority} priority`,
        meta: `${ticket.primaryContact?.firstName ?? ""} ${ticket.primaryContact?.lastName ?? ""}`.trim(),
        href: `/tickets/${ticket.id}`,
      })),
      messages: messageRows.slice(0, 5).map((row) => ({
        id: row.id,
        title: row.subject || "(No subject)",
        subtitle: row.body.slice(0, 120),
        meta: row.direction === "outbound" ? "Sent" : "Received",
        href: `/inbox?conversation=${row.conversationId}`,
      })),
      total: contacts.length + companies.length + deals.length + tickets.length + Math.min(messageRows.length, 5),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default search;
