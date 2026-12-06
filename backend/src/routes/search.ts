import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { currentWorkspaceScope, prisma } from "../lib/prisma";
import { isPostgres } from "../lib/database";
import { handleRouteError, requireWorkspace } from "../lib/http";
import { formatWorkspaceMoney, getWorkspaceBehavior } from "../lib/workspaceBehavior";
import { accessibleMailboxIds, mailboxIdsForLevel } from "../lib/mailboxAccess";

const search = new Hono();

search.get("/search", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const { user } = await requireWorkspace(c);
    const behavior = await getWorkspaceBehavior(workspaceId);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1) {
      return c.json({ contacts: [], companies: [], deals: [], tickets: [], messages: [], outbox: [], total: 0 });
    }
    const allowedMailboxes = await accessibleMailboxIds(user);
    const visibleOwnerIds = currentWorkspaceScope()?.visibleOwnerIds;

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

    // Message search must respect mailbox access. The mailbox predicate is
    // part of the index query so inaccessible hits cannot fill the LIMIT.
    type MessageSearchRow = {
      id: string;
      conversationId: string;
      subject: string | null;
      body: string;
      direction: string;
      createdAt: Date;
      match?: "message" | "attachment";
      attachmentName?: string;
    };
    let messageRows: MessageSearchRow[] = [];
    // Mailbox access is applied inside the index query. Filtering after LIMIT
    // lets unfiltered rows consume the page and hide matches a restricted user
    // is allowed to see.
    // Non-mailbox conversations are owner/team scoped, exactly like the
    // Prisma extension. Without the assignee half of this predicate, a
    // restricted member could search another user's non-mailbox conversation.
    const messageParams = [...(allowedMailboxes ?? [])];
    const placeholder = (index: number) => (isPostgres() ? `$${index + 3}` : "?");
    let mailboxClause = "";
    if (allowedMailboxes !== null) {
      const nullMailboxClause =
        visibleOwnerIds === undefined
          ? 'c."mailboxId" IS NULL'
          : `(c."mailboxId" IS NULL AND c."assigneeId" IN (${visibleOwnerIds
              .map((_, index) => placeholder(messageParams.length + index))
              .join(", ")}))`;
      const mailboxOnlyClause = allowedMailboxes.length
        ? `c."mailboxId" IN (${allowedMailboxes.map((_, index) => placeholder(index)).join(", ")})`
        : "";
      mailboxClause = `AND (${[mailboxOnlyClause, nullMailboxClause].filter(Boolean).join(" OR ")})`;
      if (visibleOwnerIds !== undefined) messageParams.push(...visibleOwnerIds);
    }
    try {
      if (isPostgres()) {
        const hits = await prisma.$queryRawUnsafe<{ conversationId: string; id: string }[]>(
          `SELECT m.id, m."conversationId"
           FROM "Message" m
           JOIN "Conversation" c ON c.id = m."conversationId"
           WHERE m."workspaceId" = $1
             AND m."spamStatus" <> 'quarantined'
             AND to_tsvector('simple', coalesce(m."subject", '') || ' ' || m.body || ' ' || coalesce(m."fromEmail", '') || ' ' || coalesce(m."toEmail", ''))
                 @@ websearch_to_tsquery('simple', $2)
             ${mailboxClause}
           ORDER BY m."createdAt" DESC
           LIMIT 40`,
          workspaceId,
          q,
          ...messageParams,
        );
        messageRows = (await prisma.message.findMany({
          where: { id: { in: hits.map((hit) => hit.id) } },
          orderBy: { createdAt: "desc" },
        })).map((row) => ({
          id: row.id,
          conversationId: row.conversationId,
          subject: row.subject,
          body: row.body,
          direction: row.direction,
          createdAt: row.createdAt,
          match: "message" as const,
        }));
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
             JOIN "Conversation" c ON c.id = f.conversationId
             JOIN "Message" m ON m.id = f.messageId
             WHERE MessageFts MATCH ? AND f.workspaceId = ?
             AND m.spamStatus <> 'quarantined'
             ${mailboxClause}
             LIMIT 40`,
            match,
            workspaceId,
            ...messageParams,
          );
          messageRows = (await prisma.message.findMany({
            where: { id: { in: hits.map((hit) => hit.messageId) } },
            orderBy: { createdAt: "desc" },
          })).map((row) => ({
            id: row.id,
            conversationId: row.conversationId,
            subject: row.subject,
            body: row.body,
            direction: row.direction,
            createdAt: row.createdAt,
            match: "message" as const,
          }));
        }
      }
    } catch {
      messageRows = [];
    }

    // Attachment filenames are not in MessageFts, so match them separately and
    // fold the hits into the same message results.
    try {
      const attachmentWhere: Prisma.MailboxAttachmentWhereInput = {
        filename: { contains: q },
        message: {
          spamStatus: { not: "quarantined" },
          ...(allowedMailboxes !== null
            ? {
                conversation: {
                  OR: [
                    ...(allowedMailboxes.length ? [{ mailboxId: { in: allowedMailboxes } }] : []),
                    visibleOwnerIds === undefined
                      ? { mailboxId: null }
                      : { mailboxId: null, assigneeId: { in: visibleOwnerIds } },
                  ],
                },
              }
            : {}),
        },
      };
      const attachments = await prisma.mailboxAttachment.findMany({
        where: attachmentWhere,
        select: {
          filename: true,
          message: {
            select: {
              id: true,
              conversationId: true,
              subject: true,
              body: true,
              direction: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
      for (const attachment of attachments) {
        const existing = messageRows.find((row) => row.id === attachment.message.id);
        if (existing) {
          existing.match = "attachment";
          existing.attachmentName = attachment.filename;
        } else {
          messageRows.push({
            id: attachment.message.id,
            conversationId: attachment.message.conversationId,
            subject: attachment.message.subject,
            body: attachment.message.body,
            direction: attachment.message.direction,
            createdAt: attachment.message.createdAt,
            match: "attachment",
            attachmentName: attachment.filename,
          });
        }
      }
      messageRows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    } catch {
      // Attachment matching is additive; message search still returns on failure.
    }

    // Outbox and draft rows live outside MessageFts. Reply-level mailbox access
    // matches the outbox screen so a search hit never opens an empty page.
    let outboxRows: { id: string; subject: string; body: string; kind: string; status: string }[] = [];
    try {
      const outboxMailboxes = await mailboxIdsForLevel(user, "reply");
      const outboxScope: Prisma.EmailOutboxWhereInput = outboxMailboxes
        ? { OR: [{ mailboxId: null }, { mailboxId: { in: outboxMailboxes } }] }
        : {};
      outboxRows = await prisma.emailOutbox.findMany({
        where: {
          AND: [
            { OR: [{ subject: { contains: q } }, { body: { contains: q } }] },
            outboxScope,
          ],
        },
        select: { id: true, subject: true, body: true, kind: true, status: true },
        orderBy: { createdAt: "desc" },
        take: 5,
      });
    } catch {
      outboxRows = [];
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
        subtitle:
          row.match === "attachment" && row.attachmentName
            ? `Attachment: ${row.attachmentName}`
            : row.body.slice(0, 120),
        meta:
          row.match === "attachment"
            ? `Attachment · ${row.direction === "outbound" ? "Sent" : "Received"}`
            : row.direction === "outbound"
              ? "Sent"
              : "Received",
        source: row.match === "attachment" ? "attachment" : "message",
        href: `/inbox?conversation=${row.conversationId}`,
      })),
      outbox: outboxRows.map((row) => {
        const draft = row.kind === "draft" || row.status === "draft";
        const status = draft ? "Draft" : row.status.charAt(0).toUpperCase() + row.status.slice(1);
        return {
          id: row.id,
          title: row.subject || "(No subject)",
          subtitle: row.body.slice(0, 120),
          meta: `Outbox · ${status}`,
          source: draft ? "draft" : "outbox",
          href: "/settings?section=outbox",
        };
      }),
      total:
        contacts.length +
        companies.length +
        deals.length +
        tickets.length +
        Math.min(messageRows.length, 5) +
        outboxRows.length,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default search;
