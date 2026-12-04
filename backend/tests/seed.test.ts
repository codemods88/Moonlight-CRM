import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { getTestServer } from "./helpers";

beforeAll(async () => {
  await getTestServer();
});

describe("seed integrity", () => {
  it("has the exact record counts requested by the spec", async () => {
    const [
      companies,
      contacts,
      deals,
      tickets,
      tasks,
      conversations,
      sequences,
      templates,
      users,
      teams,
      enrollments,
      imports,
    ] = await Promise.all([
      prismaUnscoped.company.count(),
      prismaUnscoped.contact.count(),
      prismaUnscoped.deal.count(),
      prismaUnscoped.ticket.count(),
      prismaUnscoped.task.count(),
      prismaUnscoped.conversation.count(),
      prismaUnscoped.sequence.count(),
      prismaUnscoped.emailTemplate.count(),
      prismaUnscoped.user.count(),
      prismaUnscoped.team.count(),
      prismaUnscoped.enrollment.count(),
      prismaUnscoped.import.count(),
    ]);
    expect(companies).toBe(120);
    expect(contacts).toBe(400);
    expect(deals).toBe(80);
    expect(tickets).toBe(60);
    expect(tasks).toBe(110);
    expect(conversations).toBe(24);
    expect(sequences).toBe(4);
    expect(templates).toBe(8);
    expect(users).toBe(6);
    expect(teams).toBe(3);
    expect(enrollments).toBeGreaterThanOrEqual(85);
    expect(enrollments).toBeLessThanOrEqual(95);
    expect(imports).toBe(1);
  });

  it("splits contacts between companies and homeowners", async () => {
    const [withCompany, homeowners] = await Promise.all([
      prismaUnscoped.contact.count({ where: { companyId: { not: null } } }),
      prismaUnscoped.contact.count({ where: { isHomeowner: true } }),
    ]);
    expect(withCompany).toBe(230);
    expect(homeowners).toBe(170);
  });

  it("matches the required sales stage distribution", async () => {
    const [stages, groups] = await Promise.all([
      prismaUnscoped.pipelineStage.findMany({
        where: { pipelineId: "seed_pipeline_sales" },
        select: { id: true, name: true },
      }),
      prismaUnscoped.deal.groupBy({ by: ["stageId"], _count: { _all: true } }),
    ]);
    const counts = new Map(groups.map((group) => [group.stageId, group._count._all]));
    const byName = new Map(stages.map((stage) => [stage.name, counts.get(stage.id) ?? 0]));
    expect(byName.get("Appointment scheduled")).toBe(12);
    expect(byName.get("Qualified to buy")).toBe(12);
    expect(byName.get("Presentation scheduled")).toBe(11);
    expect(byName.get("Decision maker bought-in")).toBe(9);
    expect(byName.get("Contract sent")).toBe(8);
    expect(byName.get("Closed won")).toBe(18);
    expect(byName.get("Closed lost")).toBe(10);
  });

  it("keeps won deals inside the previous twelve months", async () => {
    const won = await prismaUnscoped.deal.findMany({
      where: { stage: { isClosedWon: true } },
      select: { closedAt: true },
    });
    expect(won).toHaveLength(18);
    const now = Date.now();
    const oldest = now - 366 * 86400000;
    for (const deal of won) {
      expect(deal.closedAt).not.toBeNull();
      expect(deal.closedAt!.getTime()).toBeLessThanOrEqual(now);
      expect(deal.closedAt!.getTime()).toBeGreaterThanOrEqual(oldest);
    }
  });

  it("matches the support pipeline distribution and ticket rules", async () => {
    const groups = await prismaUnscoped.ticket.groupBy({ by: ["status"], _count: { _all: true } });
    const byStatus = new Map(groups.map((group) => [group.status, group._count._all]));
    expect(byStatus.get("New")).toBe(14);
    expect(byStatus.get("Waiting on contact")).toBe(12);
    expect(byStatus.get("Waiting on us")).toBe(16);
    expect(byStatus.get("Closed")).toBe(18);

    const [withoutContact, futureTickets, tickets] = await Promise.all([
      prismaUnscoped.ticket.count({ where: { primaryContactId: null } }),
      prismaUnscoped.ticket.count({ where: { createdAt: { gt: new Date() } } }),
      prismaUnscoped.ticket.findMany({
        select: { primaryContactId: true, primaryContact: { select: { lifecycleStage: true } } },
      }),
    ]);
    expect(withoutContact).toBe(0);
    expect(futureTickets).toBe(0);

    const customerStages = new Set(["Customer", "Evangelist"]);
    const orphanIds = tickets
      .filter((ticket) => ticket.primaryContactId && !customerStages.has(ticket.primaryContact?.lifecycleStage ?? ""))
      .map((ticket) => ticket.primaryContactId!);
    const wonDealContacts = await prismaUnscoped.dealContact.findMany({
      where: { contactId: { in: orphanIds }, deal: { stage: { isClosedWon: true } } },
      select: { contactId: true },
    });
    const wonIds = new Set(wonDealContacts.map((row) => row.contactId));
    expect(orphanIds.every((id) => wonIds.has(id))).toBe(true);
  });

  it("uses reserved .example emails and 555-01XX phone numbers everywhere", async () => {
    const [contacts, users, companies] = await Promise.all([
      prismaUnscoped.contact.findMany({ select: { email: true, phone: true } }),
      prismaUnscoped.user.findMany({ select: { email: true } }),
      prismaUnscoped.company.findMany({ select: { domain: true } }),
    ]);
    expect(contacts.every((row) => row.email.endsWith(".example"))).toBe(true);
    expect(users.every((row) => row.email.endsWith(".example"))).toBe(true);
    expect(companies.every((row) => !row.domain || row.domain.endsWith(".example"))).toBe(true);
    expect(contacts.every((row) => !row.phone || row.phone.includes("555-01"))).toBe(true);
  });

  it("associates every deal with a primary contact and every commercial deal with a company", async () => {
    const deals = await prismaUnscoped.deal.findMany({
      select: { primaryContactId: true, amount: true, companyId: true },
    });
    expect(deals.every((deal) => Boolean(deal.primaryContactId))).toBe(true);
    expect(deals.filter((deal) => deal.amount >= 95000).every((deal) => Boolean(deal.companyId))).toBe(true);
  });

  it("has 35 completed tasks and the required sequence step counts", async () => {
    const [completed, steps] = await Promise.all([
      prismaUnscoped.task.count({ where: { status: "completed" } }),
      prismaUnscoped.sequenceStep.groupBy({ by: ["sequenceId"], _count: { _all: true } }),
    ]);
    expect(completed).toBe(35);
    const counts = steps.map((row) => row._count._all).sort((a, b) => a - b);
    expect(counts).toEqual([3, 4, 5, 6]);
  });

  it("seeds the fall home show import with 42 new records", async () => {
    const row = await prismaUnscoped.import.findFirst({
      select: { name: true, objectType: true, newRecords: true, updatedRecords: true, errors: true },
    });
    expect(row?.name).toContain("Fall home show leads");
    expect(row?.objectType).toBe("contact");
    expect(row?.newRecords).toBe(42);
    expect(row?.updatedRecords).toBe(0);
    expect(row?.errors).toBe(0);
  });
});
