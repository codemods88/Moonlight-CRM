import { prisma, prismaUnscoped, workspaceContext } from "../lib/prisma";
import { HttpError } from "../lib/http";
import { appendAuditEntry } from "./auditChain";

export async function audit(
  actorId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  summary: string,
  metadata?: Record<string, unknown>,
  /** Used when the event has no actor yet, such as a failed sign-in. */
  workspaceIdOverride?: string | null,
) {
  const store = workspaceContext.getStore();
  let workspaceId = workspaceIdOverride ?? store?.workspaceId ?? null;
  if (!workspaceId && actorId) {
    const actor = await prismaUnscoped.user.findUnique({ where: { id: actorId }, select: { workspaceId: true } });
    workspaceId = actor?.workspaceId ?? null;
  }
  // Requests authenticated with an API key are attributed to the key's owner,
  // so the key id and actor kind are recorded alongside the business event.
  const actorType = store?.actorType;
  const enriched =
    store?.apiKeyId || (actorType && actorType !== "user")
      ? {
          ...(metadata ?? {}),
          ...(store?.apiKeyId ? { apiKeyId: store.apiKeyId } : {}),
          ...(actorType && actorType !== "user" ? { actorType } : {}),
        }
      : metadata;
  await appendAuditEntry({
    workspaceId,
    actorId,
    action,
    entityType,
    entityId,
    summary,
    metadata: enriched ? JSON.stringify(enriched) : null,
  });
}

export async function ensureUser(userId: string | undefined | null): Promise<string> {
  if (!userId) throw new HttpError(400, "Choose an owner.");
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw new HttpError(400, "That owner no longer exists.");
  return user.id;
}

export async function ensureCompany(companyId: string | null | undefined): Promise<string | null> {
  if (!companyId) return null;
  const company = await prisma.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { id: true },
  });
  if (!company) throw new HttpError(400, "That company no longer exists.");
  return company.id;
}

export async function setContactCompany(contactId: string, companyId: string | null) {
  await prisma.contactCompany.deleteMany({ where: { contactId } });
  await prisma.contact.update({ where: { id: contactId }, data: { companyId } });
  if (companyId) {
    await prisma.contactCompany.create({
      data: { contactId, companyId, isPrimary: true },
    });
  }
}

export async function setDealCompany(dealId: string, companyId: string | null) {
  await prisma.dealCompany.deleteMany({ where: { dealId } });
  await prisma.deal.update({ where: { id: dealId }, data: { companyId } });
  if (companyId) {
    await prisma.dealCompany.create({ data: { dealId, companyId, isPrimary: true } });
  }
}

export async function setTicketCompany(ticketId: string, companyId: string | null) {
  await prisma.ticketCompany.deleteMany({ where: { ticketId } });
  await prisma.ticket.update({ where: { id: ticketId }, data: { companyId } });
  if (companyId) {
    await prisma.ticketCompany.create({ data: { ticketId, companyId, isPrimary: true } });
  }
}

export async function setDealContact(dealId: string, contactId: string) {
  await prisma.dealContact.deleteMany({ where: { dealId } });
  await prisma.dealContact.create({ data: { dealId, contactId, isPrimary: true } });
}

export async function setTicketContact(ticketId: string, contactId: string | null) {
  await prisma.ticketContact.deleteMany({ where: { ticketId } });
  if (contactId) {
    await prisma.ticketContact.create({ data: { ticketId, contactId, isPrimary: true } });
  }
}
