import { prisma } from "../lib/prisma";

export type Check = { name: string; ok: boolean; detail: string };

export async function validateSeed(): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = "") => checks.push({ name, ok, detail });

  const [companies, contacts, deals, tickets, tasks, activities, conversations, sequences, enrollments, users] =
    await Promise.all([
      prisma.company.count(),
      prisma.contact.findMany({ select: { id: true, isHomeowner: true, email: true, lifecycleStage: true, phone: true, leadStatus: true } }),
      prisma.deal.findMany({ include: { stage: true, companies: true, primaryContact: true } }),
      prisma.ticket.findMany(),
      prisma.task.findMany({ include: { assignee: { select: { name: true } } } }),
      prisma.activity.findMany({ select: { id: true, type: true, body: true, subject: true, associations: true } }),
      prisma.conversation.findMany({ include: { messages: true } }),
      prisma.sequence.findMany({ include: { steps: true } }),
      prisma.enrollment.count(),
      prisma.user.findMany({ select: { id: true, name: true } }),
    ]);

  check("companies = 120", companies === 120, String(companies));
  check("contacts = 400", contacts.length === 400, String(contacts.length));
  const homeowners = contacts.filter((contact) => contact.isHomeowner);
  const businessContacts = contacts.filter((contact) => !contact.isHomeowner);
  check("230 company contacts", businessContacts.length === 230, String(businessContacts.length));
  check("170 homeowners", homeowners.length === 170, String(homeowners.length));
  check(
    "homeowner email domains",
    homeowners.every((contact) => /@(inbox|mail|homemail)\.example$/.test(contact.email)),
  );
  check(
    "all contact emails use .example",
    contacts.every((contact) => contact.email.endsWith(".example")),
  );
  check("fictional phone numbers", contacts.every((contact) => !contact.phone || /555-01\d\d$/.test(contact.phone)));

  check("deals = 80", deals.length === 80, String(deals.length));
  const byStage = new Map<string, number>();
  for (const deal of deals) byStage.set(deal.stage.name, (byStage.get(deal.stage.name) ?? 0) + 1);
  const expected: Record<string, number> = {
    "Appointment scheduled": 12,
    "Qualified to buy": 12,
    "Presentation scheduled": 11,
    "Decision maker bought-in": 9,
    "Contract sent": 8,
    "Closed won": 18,
    "Closed lost": 10,
  };
  for (const [stage, count] of Object.entries(expected)) {
    check(`stage ${stage} = ${count}`, byStage.get(stage) === count, String(byStage.get(stage)));
  }
  check("every deal has a primary contact", deals.every((deal) => Boolean(deal.primaryContact)));
  check("commercial deals have a company", deals.filter((deal) => deal.amount >= 95000).every((deal) => deal.companies.length > 0));

  const now = new Date();
  const won = deals.filter((deal) => deal.stage.name === "Closed won");
  check("won deals have close dates", won.every((deal) => Boolean(deal.closedAt)));
  check("won deals within 12 months", won.every((deal) => deal.closedAt && deal.closedAt.getTime() <= now.getTime() && now.getTime() - deal.closedAt.getTime() < 372 * 86400000));
  const months = new Set(won.map((deal) => `${deal.closeDate.getUTCFullYear()}-${deal.closeDate.getUTCMonth()}`));
  check("a win in every month of the last year", months.size >= 12, String(months.size));
  const commercialMonths = new Set(
    won
      .filter((deal) => deal.amount >= 90000)
      .map((deal) => `${deal.closeDate.getUTCFullYear()}-${deal.closeDate.getUTCMonth()}`),
  );
  check("8 months with a commercial win >= $90,000", commercialMonths.size >= 8, String(commercialMonths.size));

  const open = deals.filter((deal) => !deal.closedAt);
  const overdue = open.filter((deal) => deal.closeDate.getTime() < now.getTime());
  check("at most 4 overdue open deals", overdue.length <= 4, String(overdue.length));
  check(
    "overdue deals only in late stages",
    overdue.every((deal) => ["Decision maker bought-in", "Contract sent"].includes(deal.stage.name)),
  );
  check(
    "open close dates within -3..90 days",
    open.every((deal) => deal.closeDate.getTime() >= now.getTime() - 3.1 * 86400000 && deal.closeDate.getTime() <= now.getTime() + 90.1 * 86400000),
  );
  check(
    "residential amount ranges",
    deals.every((deal) => {
      if (deal.amount >= 95000) return deal.amount <= 520000;
      if (deal.amount >= 18000) return deal.amount <= 64000;
      if (deal.amount >= 11000) return deal.amount <= 19000;
      return deal.amount >= 7000 && deal.amount <= 42000;
    }),
  );

  check("tickets = 60", tickets.length === 60, String(tickets.length));
  const ticketStatuses = new Map<string, number>();
  for (const ticket of tickets) ticketStatuses.set(ticket.status, (ticketStatuses.get(ticket.status) ?? 0) + 1);
  check("ticket status distribution", JSON.stringify(Object.fromEntries(ticketStatuses)) === JSON.stringify({
    New: 14,
    "Waiting on contact": 12,
    "Waiting on us": 16,
    Closed: 18,
  }), JSON.stringify(Object.fromEntries(ticketStatuses)));
  check("no future tickets", tickets.every((ticket) => ticket.createdAt.getTime() <= now.getTime()));
  const supportNames = tickets.filter((ticket) => ["Hannah Kowalski", "Jordan Ellery"].some((name) => users.find((user) => user.id === ticket.ownerId)?.name === name));
  check("most tickets owned by support", supportNames.length >= 40, String(supportNames.length));

  check("tasks = 110", tasks.length === 110, String(tasks.length));
  const completed = tasks.filter((task) => task.status === "completed");
  check("35 completed tasks", completed.length === 35, String(completed.length));
  const openTasks = tasks.filter((task) => task.status === "open");
  const overdueTasks = openTasks.filter((task) => task.dueDate.getTime() < now.getTime() - 86400000);
  check("12 overdue tasks", overdueTasks.length === 12, String(overdueTasks.length));
  const todayTasks = openTasks.filter((task) => task.dueDate.toDateString() === now.toDateString());
  check("8 tasks due today", todayTasks.length === 8, String(todayTasks.length));
  check("Dana owns about 40 tasks", tasks.filter((task) => task.assignee?.name === "Dana Whitfield").length >= 30, String(tasks.filter((task) => task.assignee?.name === "Dana Whitfield").length));
  check("task types valid", tasks.every((task) => ["Call", "Email", "To-do"].includes(task.type)));

  check("activities = 2000", activities.length === 2000, String(activities.length));
  const emailBodies = activities.filter((activity) => activity.type === "email").map((activity) => activity.body);
  check("email bodies are unique", new Set(emailBodies).size === emailBodies.length, `${emailBodies.length} emails`);
  check("no empty email bodies", emailBodies.every((body) => body && body.length > 40));
  const openDealActivityCounts = await Promise.all(
    open.map((deal) =>
      prisma.activityAssociation.count({ where: { recordType: "deal", recordId: deal.id } }),
    ),
  );
  check("open deals have 2+ activities", openDealActivityCounts.every((count) => count >= 2), String(Math.min(...openDealActivityCounts)));

  check("conversations = 24", conversations.length === 24, String(conversations.length));
  check("5 unread conversations", conversations.filter((conversation) => conversation.unread).length === 5);
  check("conversations have 2-6 messages", conversations.every((conversation) => conversation.messages.length >= 2 && conversation.messages.length <= 6));
  check("channels: 14 email, 6 chat, 4 form", JSON.stringify(conversations.reduce<Record<string, number>>((acc, conversation) => {
    acc[conversation.channel] = (acc[conversation.channel] ?? 0) + 1;
    return acc;
  }, {})) === JSON.stringify({ email: 14, chat: 6, form: 4 }));

  check("sequences = 4", sequences.length === 4, String(sequences.length));
  check("sequence step counts", JSON.stringify(sequences.map((sequence) => sequence.steps.length).sort()) === JSON.stringify([3, 4, 5, 6]));
  check("enrollments = 90", enrollments === 90, String(enrollments));

  const wonContactIds = new Set(won.map((deal) => deal.primaryContactId));
  const openContactIds = new Set(open.map((deal) => deal.primaryContactId));
  check(
    "won contacts are not leads",
    contacts.filter((contact) => wonContactIds.has(contact.id)).every((contact) => ["Customer", "Evangelist"].includes(contact.lifecycleStage)),
  );
  check(
    "open deal contacts are opportunities",
    contacts.filter((contact) => openContactIds.has(contact.id) && !wonContactIds.has(contact.id)).every((contact) => contact.lifecycleStage === "Opportunity"),
  );

  const companyDomains = await prisma.company.findMany({ select: { domain: true } });
  check("company domains end in .example", companyDomains.every((company) => company.domain.endsWith(".example")));

  return checks;
}

if (import.meta.main) {
  const checks = await validateSeed();
  const failed = checks.filter((item) => !item.ok);
  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail ? ` (${item.detail})` : ""}`);
  }
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  await prisma.$disconnect();
  process.exit(failed.length ? 1 : 0);
}
