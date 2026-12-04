import { prisma, workspaceContext } from "../lib/prisma";
import { formatWorkspaceMoney, getWorkspaceBehavior } from "../lib/workspaceBehavior";

async function moneyFormatter() {
  const settings = await getWorkspaceBehavior(workspaceContext.getStore()?.workspaceId);
  return (value: number) => formatWorkspaceMoney(value, settings);
}

const daysSince = (date: Date | null | undefined) => {
  if (!date) return null;
  const diff = Date.now() - new Date(date).getTime();
  return Math.max(0, Math.floor(diff / 86400000));
};

function relativeActivity(date: Date | null | undefined): string {
  const days = daysSince(date);
  if (days === null) return "No activity recorded";
  if (days === 0) return "Last activity today";
  if (days === 1) return "Last activity yesterday";
  return `Last activity ${days} days ago`;
}

/**
 * Factual, server-side record summaries derived only from database fields.
 * No generated business claims are invented here.
 */
export async function contactSummary(contactId: string) {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    include: {
      companies: { include: { company: { select: { id: true, name: true } } } },
      deals: { include: { deal: { select: { id: true, name: true, amount: true, closedAt: true } } } },
      tickets: { where: { ticket: { status: { not: "Closed" } } }, include: { ticket: { select: { id: true, status: true } } } },
      primaryDeal: { select: { id: true, amount: true, closedAt: true, stage: { select: { name: true } } } },
    },
  });
  if (!contact) return { summary: "", highlights: [] };
  const money = await moneyFormatter();

  const openDeals = contact.primaryDeal.filter((deal) => !deal.closedAt);
  const wonDeals = contact.primaryDeal.filter((deal) => deal.closedAt);
  const openValue = openDeals.reduce((sum, deal) => sum + deal.amount, 0);
  const company = contact.companies.find((item) => item.isPrimary)?.company;

  const parts = [
    `${contact.firstName} ${contact.lastName} is a ${contact.isHomeowner ? "homeowner" : contact.title || "contact"} in ${contact.city}, California.`,
    `Lifecycle stage is ${contact.lifecycleStage} with lead status ${contact.leadStatus}.`,
  ];
  if (company) parts.push(`Primary company: ${company.name}.`);
  if (openDeals.length) {
    parts.push(
      `${openDeals.length} open deal${openDeals.length > 1 ? "s" : ""} worth ${money(openValue)}; the furthest stage is ${openDeals[0].stage.name}.`,
    );
  }
  if (wonDeals.length) {
    parts.push(`${wonDeals.length} closed-won deal${wonDeals.length > 1 ? "s" : ""} totalling ${money(wonDeals.reduce((sum, deal) => sum + deal.amount, 0))}.`);
  }
  if (!openDeals.length && !wonDeals.length) parts.push("No deals are currently associated.");
  if (contact.tickets.length) parts.push(`${contact.tickets.length} open support ticket${contact.tickets.length > 1 ? "s" : ""}.`);
  parts.push(`${relativeActivity(contact.lastActivityAt)}.`);

  return {
    summary: parts.join(" "),
    highlights: [
      { label: "Lifecycle stage", value: contact.lifecycleStage },
      { label: "Lead status", value: contact.leadStatus },
      { label: "Open pipeline", value: money(openValue) },
      { label: "Open tickets", value: String(contact.tickets.length) },
      { label: "Created", value: contact.createdAt.toISOString() },
      { label: "Last activity", value: contact.lastActivityAt?.toISOString() ?? "" },
    ],
  };
}

export async function companySummary(companyId: string) {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    include: {
      contacts: { include: { contact: { select: { id: true, firstName: true, lastName: true, lifecycleStage: true } } } },
      deals: { include: { deal: { select: { id: true, amount: true, closedAt: true, stage: { select: { name: true } } } } } },
      tickets: { include: { ticket: { select: { id: true, status: true } } } },
    },
  });
  if (!company) return { summary: "", highlights: [] };
  const money = await moneyFormatter();
  const openDeals = company.deals.filter((item) => !item.deal.closedAt);
  const wonDeals = company.deals.filter((item) => item.deal.closedAt);
  const openTickets = company.tickets.filter((item) => item.ticket.status !== "Closed");

  const parts = [
    `${company.name} is a ${company.industry.toLowerCase()} organization in ${company.city}, California.`,
    `${company.contacts.length} associated contact${company.contacts.length === 1 ? "" : "s"}.`,
  ];
  if (openDeals.length) {
    parts.push(
      `${openDeals.length} open deal${openDeals.length > 1 ? "s" : ""} totalling ${money(openDeals.reduce((sum, item) => sum + item.deal.amount, 0))}.`,
    );
  }
  if (wonDeals.length) {
    parts.push(`${wonDeals.length} closed-won deal${wonDeals.length > 1 ? "s" : ""} totalling ${money(wonDeals.reduce((sum, item) => sum + item.deal.amount, 0))}.`);
  }
  if (openTickets.length) parts.push(`${openTickets.length} open support ticket${openTickets.length > 1 ? "s" : ""}.`);
  parts.push(`${relativeActivity(company.lastActivityAt)}.`);

  return {
    summary: parts.join(" "),
    highlights: [
      { label: "Industry", value: company.industry },
      { label: "Location", value: `${company.city}, CA` },
      { label: "Contacts", value: String(company.contacts.length) },
      { label: "Open pipeline", value: money(openDeals.reduce((sum, item) => sum + item.deal.amount, 0)) },
      { label: "Open tickets", value: String(openTickets.length) },
      { label: "Created", value: company.createdAt.toISOString() },
    ],
  };
}

export async function dealSummary(dealId: string) {
  const deal = await prisma.deal.findUnique({
    where: { id: dealId },
    include: {
      stage: true,
      pipeline: true,
      owner: { select: { id: true, name: true } },
      primaryContact: { select: { id: true, firstName: true, lastName: true, city: true } },
      companies: { include: { company: { select: { id: true, name: true } } } },
    },
  });
  if (!deal) return { summary: "", highlights: [] };
  const money = await moneyFormatter();
  const activityCount = await prisma.activity.count({
    where: { associations: { some: { recordType: "deal", recordId: dealId } } },
  });
  const company = deal.companies[0]?.company;
  const parts = [
    `${deal.name} is a ${money(deal.amount)} deal in ${deal.stage.name} (${deal.stage.probability}% probability).`,
    `Close date ${deal.closeDate.toISOString().slice(0, 10)}${deal.closedAt ? " (closed)" : ""}.`,
    `Owner ${deal.owner.name}.`,
    `Primary contact ${deal.primaryContact.firstName} ${deal.primaryContact.lastName} in ${deal.primaryContact.city}.`,
  ];
  if (company) parts.push(`Company: ${company.name}.`);
  if (deal.lostReason) parts.push(`Lost reason: ${deal.lostReason}.`);
  parts.push(`${activityCount} timeline activit${activityCount === 1 ? "y" : "ies"}.`);
  if (!deal.closedAt) parts.push(`Weighted value ${money(Math.round((deal.amount * deal.stage.probability) / 100))}.`);

  return {
    summary: parts.join(" "),
    highlights: [
      { label: "Amount", value: money(deal.amount) },
      { label: "Stage", value: deal.stage.name },
      { label: "Probability", value: `${deal.stage.probability}%` },
      { label: "Weighted", value: money(Math.round((deal.amount * deal.stage.probability) / 100)) },
      { label: "Close date", value: deal.closeDate.toISOString() },
      { label: "Activities", value: String(activityCount) },
    ],
  };
}

export async function ticketSummary(ticketId: string) {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      owner: { select: { id: true, name: true } },
      primaryContact: { select: { id: true, firstName: true, lastName: true } },
      companies: { include: { company: { select: { id: true, name: true } } } },
    },
  });
  if (!ticket) return { summary: "", highlights: [] };
  const activityCount = await prisma.activity.count({
    where: { associations: { some: { recordType: "ticket", recordId: ticketId } } },
  });
  const openDays = Math.max(0, Math.floor((Date.now() - ticket.createdAt.getTime()) / 86400000));
  const company = ticket.companies[0]?.company;
  const parts = [
    `${ticket.name} is a ${ticket.priority.toLowerCase()} priority ${ticket.category.toLowerCase()} ticket in ${ticket.status}.`,
    ticket.primaryContact
      ? `Contact: ${ticket.primaryContact.firstName} ${ticket.primaryContact.lastName}.`
      : "No primary contact is associated.",
  ];
  if (company) parts.push(`Company: ${company.name}.`);
  parts.push(`Source ${ticket.source}. Owner ${ticket.owner?.name ?? "unassigned"}.`);
  parts.push(ticket.closedAt ? `Closed after ${openDays} days.` : `Open for ${openDays} days.`);
  parts.push(`${activityCount} timeline activit${activityCount === 1 ? "y" : "ies"}.`);

  return {
    summary: parts.join(" "),
    highlights: [
      { label: "Status", value: ticket.status },
      { label: "Priority", value: ticket.priority },
      { label: "Category", value: ticket.category },
      { label: "Source", value: ticket.source },
      { label: "Created", value: ticket.createdAt.toISOString() },
      { label: "Activities", value: String(activityCount) },
    ],
  };
}
