import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { isPostgres } from "../lib/database";
import { handleRouteError, requireWorkspace } from "../lib/http";
import { formatWorkspaceMoney, getWorkspaceBehavior } from "../lib/workspaceBehavior";

const search = new Hono();

search.get("/search", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const behavior = await getWorkspaceBehavior(workspaceId);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1) {
      return c.json({ contacts: [], companies: [], deals: [], tickets: [], total: 0 });
    }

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
      total: contacts.length + companies.length + deals.length + tickets.length,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default search;
