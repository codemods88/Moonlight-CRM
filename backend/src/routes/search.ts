import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, requireUser } from "../lib/http";

const search = new Hono();

search.get("/search", async (c) => {
  try {
    await requireUser(c);
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 1) {
      return c.json({ contacts: [], companies: [], deals: [], tickets: [], total: 0 });
    }

    const [contacts, companies, deals, tickets] = await Promise.all([
      prisma.contact.findMany({
        where: {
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
        subtitle: `${deal.stage.name} · $${deal.amount.toLocaleString("en-US")}`,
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
