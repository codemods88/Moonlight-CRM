import { hashPassword } from "better-auth/crypto";
import type { Prisma } from "@prisma/client";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { TEAMS, TASK_QUEUES } from "./dataset";
import {
  CONVERSATION_SUBJECTS,
  INBOUND_MESSAGES,
  OUTBOUND_MESSAGES,
  SEQUENCE_DEFINITIONS,
  TEMPLATE_DEFINITIONS,
  callContent,
  emailContent,
  meetingContent,
  noteContent,
  reference,
  type ContentContext,
} from "./content";
import {
  applyLifecycles,
  buildCompanies,
  buildContacts,
  buildDeals,
  buildTasks,
  buildTickets,
  customerCandidates,
  type SeedCompany,
  type SeedContact,
  type SeedDeal,
  type SeedTask,
  type SeedTicket,
  type SeedUser,
} from "./builders";
import { chance, int, makeRng, pad, pick, type Rng } from "./random";

export const DEMO_PASSWORD = "hubspot-demo";
export const DEMO_EMAIL = "dana.whitfield@brightwavesolar.example";
const SEED_VERSION = "1.0.0";

const USER_DEFS = [
  { key: "dana", name: "Dana Whitfield", email: DEMO_EMAIL, role: "super_admin", jobTitle: "VP of Sales", team: "Residential Sales" },
  { key: "marcus", name: "Marcus Oyelaran", email: "marcus.oyelaran@brightwavesolar.example", role: "admin", jobTitle: "Commercial Account Executive", team: "Commercial Sales" },
  { key: "priya", name: "Priya Raman", email: "priya.raman@brightwavesolar.example", role: "member", jobTitle: "Residential Account Executive", team: "Residential Sales" },
  { key: "tomas", name: "Tomás Ibarra", email: "tomas.ibarra@brightwavesolar.example", role: "member", jobTitle: "Sales Development Rep", team: "Commercial Sales" },
  { key: "hannah", name: "Hannah Kowalski", email: "hannah.kowalski@brightwavesolar.example", role: "member", jobTitle: "Customer Success Manager", team: "Customer Success" },
  { key: "jordan", name: "Jordan Ellery", email: "jordan.ellery@brightwavesolar.example", role: "member", jobTitle: "Support Specialist", team: "Customer Success" },
];

type Assoc = { recordType: "contact" | "company" | "deal" | "ticket"; recordId: string; label?: string };

type SeedActivity = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  subject: string | null;
  direction: string | null;
  outcome: string | null;
  duration: number | null;
  occurredAt: Date;
  ownerId: string | null;
  associations: Assoc[];
  seedKey: string;
  comments: { authorName: string; body: string; authorId: string | null }[];
};

function atUtc(date: Date): Date {
  return new Date(date);
}

function contextFor(contact: SeedContact, companyName: string | undefined, product: string, rep: string, amount?: number): ContentContext {
  return {
    firstName: contact.firstName,
    lastName: contact.lastName,
    company: companyName,
    city: contact.city,
    address: contact.address,
    product,
    amount,
    rep,
  };
}

function productFor(deal: SeedDeal): string {
  if (deal.kind === "battery") return "home battery";
  if (deal.kind === "ev") return "EV charger";
  if (deal.kind === "commercial") return "commercial solar array";
  return "residential solar system";
}

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1, 2)}`;
}

export type SeedResult = {
  seedDate: string;
  counts: Record<string, number>;
};

async function ensureUsers(seedDate: Date): Promise<{ users: SeedUser[]; teamIds: Record<string, string> }> {
  const teamIds: Record<string, string> = {};
  for (const [index, team] of TEAMS.entries()) {
    const id = `seed_team_${pad(index + 1, 2)}`;
    const existing = await prisma.team.findFirst({ where: { name: team.name } });
    const saved = existing
      ? await prisma.team.update({ where: { id: existing.id }, data: { description: team.description } })
      : await prisma.team.create({ data: { id, name: team.name, description: team.description } });
    teamIds[team.name] = saved.id;
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const users: SeedUser[] = [];

  for (const def of USER_DEFS) {
    const existing = await prisma.user.findUnique({ where: { email: def.email } });
    const id = existing?.id ?? `seed_user_${def.key}`;
    const data = {
      name: def.name,
      email: def.email,
      role: def.role,
      jobTitle: def.jobTitle,
      teamId: teamIds[def.team],
      lastActiveAt: new Date(seedDate.getTime() - int(makeRng(def.key.length), 0, 72) * 3600000),
      isSeed: true,
      seedKey: `user_${def.key}`,
      seedDate,
      emailVerified: true,
    };
    await prisma.user.upsert({
      where: { email: def.email },
      create: { id, ...data },
      update: data,
    });
    const credential = await prisma.account.findFirst({
      where: { userId: id, providerId: "credential" },
    });
    if (credential) {
      await prisma.account.update({ where: { id: credential.id }, data: { password: passwordHash } });
    } else {
      await prisma.account.create({
        data: {
          id: `seed_account_${def.key}`,
          accountId: id,
          providerId: "credential",
          userId: id,
          password: passwordHash,
        },
      });
    }
    users.push({
      id,
      name: def.name,
      email: def.email,
      role: def.role,
      jobTitle: def.jobTitle,
      teamId: teamIds[def.team],
    });
  }

  for (const teamId of Object.values(teamIds)) {
    const lead = users.find((user) => user.teamId === teamId);
    if (lead) await prisma.team.update({ where: { id: teamId }, data: { leadId: lead.id } });
  }

  return { users, teamIds };
}

async function clearDemoData() {
  await prisma.payment.deleteMany();
  await prisma.creditNoteLine.deleteMany();
  await prisma.creditNote.deleteMany();
  await prisma.invoiceLine.deleteMany();
  await prisma.invoice.deleteMany();
  await prisma.quoteLine.deleteMany();
  await prisma.quote.deleteMany();
  await prisma.product.deleteMany();
  await prisma.activityComment.deleteMany();
  await prisma.activityAssociation.deleteMany();
  await prisma.activity.deleteMany();
  await prisma.message.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.enrollment.deleteMany();
  await prisma.sequenceStep.deleteMany();
  await prisma.sequence.deleteMany();
  await prisma.emailTemplate.deleteMany();
  await prisma.importRowError.deleteMany();
  await prisma.import.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.savedView.deleteMany();
  await prisma.task.deleteMany();
  await prisma.taskQueue.deleteMany();
  await prisma.ticketContact.deleteMany();
  await prisma.ticketCompany.deleteMany();
  await prisma.ticket.deleteMany();
  await prisma.dealContact.deleteMany();
  await prisma.dealCompany.deleteMany();
  await prisma.deal.deleteMany();
  await prisma.contactCompany.deleteMany();
  await prisma.contact.deleteMany();
  await prisma.company.deleteMany();
  await prisma.pipelineStage.deleteMany();
  await prisma.pipeline.deleteMany();
  await prisma.appSetting.deleteMany();
  await prisma.emailOutbox.deleteMany();
  await prisma.mailboxAccess.deleteMany();
  await prisma.mailbox.deleteMany();
  await prisma.sequenceRun.deleteMany();
  await prisma.customField.deleteMany();

  // Seed users are recreated. Any account the operator created is preserved,
  // including the currently authenticated administrator.
  await prisma.user.deleteMany({
    where: { isSeed: true, email: { not: DEMO_EMAIL } },
  });
}

async function ensureDemoWorkspace() {
  const existing = await prismaUnscoped.workspace.findFirst({ where: { slug: "brightwave-solar" } });
  if (existing) return existing;
  return prismaUnscoped.workspace.create({ data: { name: "Brightwave Solar", slug: "brightwave-solar" } });
}

export async function seedDatabase(options: { reset?: boolean; workspaceId?: string } = {}): Promise<SeedResult> {
  const workspace = options.workspaceId
    ? { id: options.workspaceId }
    : await ensureDemoWorkspace();
  return runWithWorkspace(workspace.id, () => seedDatabaseInWorkspace(workspace.id, options));
}

async function seedDatabaseInWorkspace(workspaceId: string, options: { reset?: boolean } = {}): Promise<SeedResult> {
  if (options.reset) {
    await clearDemoData();
  }

  const now = new Date();
  const seedDate = new Date(now);
  const rng = makeRng(20261203);
  const { users } = await ensureUsers(seedDate);

  // The demo workspace ships on Growth so Mail Operations are available to
  // explore. New customer workspaces still start on Core.
  await prisma.workspacePlan.upsert({
    where: { workspaceId },
    create: { workspaceId, planId: "growth", status: "active", source: "manual", notes: "Seeded demo workspace" },
    update: { planId: "growth", status: "active", source: "manual", notes: "Seeded demo workspace" },
  });

  // Pipelines
  const salesStageDefs = [
    { name: "Appointment scheduled", probability: 20 },
    { name: "Qualified to buy", probability: 40 },
    { name: "Presentation scheduled", probability: 60 },
    { name: "Decision maker bought-in", probability: 80 },
    { name: "Contract sent", probability: 90 },
    { name: "Closed won", probability: 100, isClosedWon: true },
    { name: "Closed lost", probability: 0, isClosedLost: true },
  ];
  const supportStageDefs = [
    { name: "New", probability: 0 },
    { name: "Waiting on contact", probability: 33 },
    { name: "Waiting on us", probability: 66 },
    { name: "Closed", probability: 100, isClosedWon: true },
  ];

  const salesPipelineId = "seed_pipeline_sales";
  const supportPipelineId = "seed_pipeline_support";
  await prisma.pipeline.createMany({
    data: [
      { id: salesPipelineId, name: "Sales Pipeline", objectType: "deal", isDefault: true },
      { id: supportPipelineId, name: "Support Pipeline", objectType: "ticket", isDefault: true },
    ],
  });
  await prisma.pipelineStage.createMany({
    data: [
      ...salesStageDefs.map((stage, index) => ({
        id: `seed_stage_sales_${index + 1}`,
        pipelineId: salesPipelineId,
        name: stage.name,
        probability: stage.probability,
        order: index + 1,
        isClosedWon: Boolean(stage.isClosedWon),
        isClosedLost: Boolean(stage.isClosedLost),
      })),
      ...supportStageDefs.map((stage, index) => ({
        id: `seed_stage_support_${index + 1}`,
        pipelineId: supportPipelineId,
        name: stage.name,
        probability: stage.probability,
        order: index + 1,
        isClosedWon: Boolean(stage.isClosedWon),
        isClosedLost: false,
      })),
    ],
  });

  // CRM records
  const companies = buildCompanies(rng, users);
  const contacts = buildContacts(rng, users, companies);
  const salesStages = salesStageDefs.map((stage, index) => ({
    id: `seed_stage_sales_${index + 1}`,
    name: stage.name,
    probability: stage.probability,
    isClosedWon: Boolean(stage.isClosedWon),
    isClosedLost: Boolean(stage.isClosedLost),
  }));
  const deals = buildDeals(rng, users, contacts, salesStages, now);
  applyLifecycles(rng, contacts, deals);
  const tickets = buildTickets(rng, users, contacts, now);
  const tasks = buildTasks(rng, users, contacts, now);

  const companyById = new Map(companies.map((company) => [company.id, company]));
  const contactById = new Map(contacts.map((contact) => [contact.id, contact]));
  const userById = new Map(users.map((user) => [user.id, user]));
  const repName = (id: string | null | undefined) => (id ? userById.get(id)?.name ?? "Brightwave Solar" : "Brightwave Solar");

  // Insert companies, contacts, deals.
  await prisma.company.createMany({
    data: companies.map((company) => ({
      id: company.id,
      name: company.name,
      domain: company.domain,
      phone: company.phone,
      industry: company.industry,
      city: company.city,
      state: "CA",
      employeeCount: company.employeeCount,
      description: company.description,
      ownerId: company.ownerId,
      isSeed: true,
      seedKey: company.seedKey,
      seedDate,
      createdAt: new Date(seedDate.getTime() - int(rng, 300, 900) * 86400000),
    })),
  });

  await prisma.contact.createMany({
    data: contacts.map((contact) => ({
      id: contact.id,
      firstName: contact.firstName,
      lastName: contact.lastName,
      email: contact.email,
      phone: contact.phone,
      title: contact.title,
      city: contact.city,
      state: "CA",
      address: contact.address,
      isHomeowner: contact.isHomeowner,
      lifecycleStage: contact.lifecycleStage,
      leadStatus: contact.leadStatus,
      ownerId: contact.ownerId,
      companyId: contact.companyId ?? null,
      isSeed: true,
      seedKey: contact.seedKey,
      seedDate,
      createdAt: new Date(seedDate.getTime() - int(rng, 20, 700) * 86400000),
    })),
  });

  await prisma.contactCompany.createMany({
    data: contacts
      .filter((contact) => contact.companyId)
      .map((contact) => ({
        id: `seed_cc_${contact.id.replace("seed_contact_", "")}`,
        contactId: contact.id,
        companyId: contact.companyId as string,
        isPrimary: true,
      })),
  });

  await prisma.deal.createMany({
    data: deals.map((deal) => ({
      id: deal.id,
      name: deal.name,
      amount: deal.amount,
      pipelineId: salesPipelineId,
      stageId: deal.stageId,
      closeDate: deal.closeDate,
      closedAt: deal.closedAt,
      lostReason: deal.lostReason,
      priority: deal.priority,
      ownerId: deal.ownerId,
      primaryContactId: deal.primaryContactId,
      companyId: deal.companyId ?? null,
      description: `${productFor(deal)} for ${contactById.get(deal.primaryContactId)?.city ?? "Sacramento"}.`,
      isSeed: true,
      seedKey: deal.seedKey,
      seedDate,
      createdAt: new Date(
        Math.min(
          seedDate.getTime() - 86400000,
          deal.closeDate.getTime() - int(rng, 20, 90) * 86400000,
        ),
      ),
    })),
  });

  await prisma.product.createMany({
    data: [
      {
        id: "seed_product_residential_solar",
        workspaceId,
        name: "Residential solar installation",
        sku: "SOL-RES",
        description: "Design, permits, panels, inverter and installation for a residential rooftop system.",
        unitPriceMinor: 28_000,
        currency: "USD",
        currencyDecimals: 0,
        taxRateBasisPoints: 0,
      },
      {
        id: "seed_product_battery",
        workspaceId,
        name: "Battery storage add-on",
        sku: "BAT-10",
        description: "10 kWh battery, backup gateway and installation.",
        unitPriceMinor: 9_500,
        currency: "USD",
        currencyDecimals: 0,
        taxRateBasisPoints: 0,
      },
      {
        id: "seed_product_ev_charger",
        workspaceId,
        name: "EV charger installation",
        sku: "EV-L2",
        description: "Level 2 charger, dedicated circuit and permit.",
        unitPriceMinor: 2_400,
        currency: "USD",
        currencyDecimals: 0,
        taxRateBasisPoints: 0,
      },
      {
        id: "seed_product_survey",
        workspaceId,
        name: "Commercial site survey",
        sku: "SUR-COM",
        description: "Load analysis, roof inspection and production model for a commercial site.",
        unitPriceMinor: 750,
        currency: "USD",
        currencyDecimals: 0,
        taxRateBasisPoints: 0,
      },
    ],
  });

  await prisma.dealContact.createMany({
    data: deals.map((deal) => ({
      id: `seed_dc_${deal.seedKey}`,
      dealId: deal.id,
      contactId: deal.primaryContactId,
      isPrimary: true,
    })),
  });
  await prisma.dealCompany.createMany({
    data: deals
      .filter((deal) => deal.companyId)
      .map((deal) => ({
        id: `seed_dcmp_${deal.seedKey}`,
        dealId: deal.id,
        companyId: deal.companyId as string,
        isPrimary: true,
      })),
  });

  await prisma.ticket.createMany({
    data: tickets.map((ticket) => ({
      id: ticket.id,
      name: ticket.name,
      description: ticket.description,
      status: ticket.status,
      priority: ticket.priority,
      ownerId: ticket.ownerId,
      source: ticket.source,
      category: ticket.category,
      primaryContactId: ticket.primaryContactId,
      companyId: ticket.companyId ?? null,
      closedAt: ticket.closedAt,
      isSeed: true,
      seedKey: ticket.seedKey,
      seedDate,
      createdAt: ticket.createdAt,
    })),
  });

  await prisma.ticketContact.createMany({
    data: tickets.map((ticket) => ({
      id: `seed_tc_${ticket.seedKey}`,
      ticketId: ticket.id,
      contactId: ticket.primaryContactId,
      isPrimary: true,
    })),
  });
  await prisma.ticketCompany.createMany({
    data: tickets
      .filter((ticket) => ticket.companyId)
      .map((ticket) => ({
        id: `seed_tcmp_${ticket.seedKey}`,
        ticketId: ticket.id,
        companyId: ticket.companyId as string,
        isPrimary: true,
      })),
  });

  // Task queues + tasks
  const queueIds: Record<string, string> = {};
  for (const [index, queue] of TASK_QUEUES.entries()) {
    const id = `seed_queue_${index + 1}`;
    queueIds[queue.name] = id;
    await prisma.taskQueue.create({ data: { id, name: queue.name, description: queue.description } });
  }
  await prisma.task.createMany({
    data: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      type: task.type,
      priority: task.priority,
      queueId: queueIds[task.queueName],
      assigneeId: task.assigneeId,
      contactId: task.contactId,
      companyId: task.companyId,
      notes: task.notes,
      completedAt: task.completedAt,
      isSeed: true,
      seedKey: task.seedKey,
      seedDate,
      createdAt: task.createdAt,
    })),
  });

  // Activities
  const activities = buildActivities(rng, contacts, companies, deals, tickets, tasks, users, now);
  const associationRows: Prisma.ActivityAssociationCreateManyInput[] = [];
  const associationKeys = new Set<string>();
  for (const activity of activities) {
    for (const assoc of activity.associations) {
      const key = `${activity.id}:${assoc.recordType}:${assoc.recordId}`;
      if (associationKeys.has(key)) continue;
      associationKeys.add(key);
      associationRows.push({
        id: `seed_aa_${activity.id.replace("seed_activity_", "")}_${assoc.recordType}_${assoc.recordId.replace(/[^a-z0-9]/gi, "").slice(-8)}`,
        activityId: activity.id,
        recordType: assoc.recordType,
        recordId: assoc.recordId,
      });
    }
  }

  await prisma.activity.createMany({
    data: activities.map((activity) => ({
      id: activity.id,
      type: activity.type,
      title: activity.title,
      body: activity.body,
      subject: activity.subject,
      direction: activity.direction,
      outcome: activity.outcome,
      duration: activity.duration,
      occurredAt: activity.occurredAt,
      ownerId: activity.ownerId,
      isSeed: true,
      seedKey: activity.seedKey,
      seedDate,
    })),
  });
  await prisma.activityAssociation.createMany({ data: associationRows });
  const commentRows = activities.flatMap((activity, activityIndex) =>
    activity.comments.map((comment, commentIndex) => ({
      id: `seed_ac_${pad(activityIndex + 1, 4)}_${commentIndex + 1}`,
      activityId: activity.id,
      authorId: comment.authorId,
      authorName: comment.authorName,
      body: comment.body,
      createdAt: new Date(activity.occurredAt.getTime() + 3600000),
    })),
  );
  if (commentRows.length) await prisma.activityComment.createMany({ data: commentRows });

  // Inbox
  const inbox = buildInbox(rng, contacts, users, now);
  await prisma.conversation.createMany({ data: inbox.conversations });
  await prisma.message.createMany({ data: inbox.messages });

  // Sequences
  const sequenceIds: string[] = [];
  for (const [index, definition] of SEQUENCE_DEFINITIONS.entries()) {
    const id = `seed_sequence_${index + 1}`;
    sequenceIds.push(id);
    await prisma.sequence.create({
      data: {
        id,
        name: definition.name,
        description: definition.description,
        status: index === 3 ? "paused" : "active",
        ownerId: users[index % 2 === 0 ? 0 : 2].id,
        settings: JSON.stringify({ sendWindow: "9:00–17:00 PT", timezone: "America/Los_Angeles" }),
        isSeed: true,
        seedKey: `sequence_${index + 1}`,
        seedDate,
      },
    });
    await prisma.sequenceStep.createMany({
      data: definition.steps.map((step, stepIndex) => ({
        id: `seed_seqstep_${index + 1}_${stepIndex + 1}`,
        sequenceId: id,
        order: stepIndex + 1,
        type: step.type,
        subject: "subject" in step ? step.subject : null,
        body:
          step.type === "automated_email" || step.type === "manual_email"
            ? `Hi {{contact.first_name}},\n\n${
                "subject" in step ? step.subject : "Following up"
              } — I wanted to share the latest update on your project.\n\nBest,\nBrightwave Solar`
            : null,
        delayDays: step.delayDays,
        taskTitle: "taskTitle" in step ? step.taskTitle : null,
        taskType: step.type === "call_task" ? "Call" : step.type === "general_task" ? "To-do" : null,
        notes: step.type === "call_task" ? "Review the proposal before the call and confirm the decision timeline." : null,
      })),
    });
  }

  const enrollmentContacts = contacts.slice(120, 210);
  const enrollmentStatuses = ["active", "active", "active", "active", "active", "paused", "completed", "completed", "unenrolled"];
  await prisma.enrollment.createMany({
    data: enrollmentContacts.map((contact, index) => {
      const sequenceId = sequenceIds[index % sequenceIds.length];
      const enrolledAt = new Date(now.getTime() - int(rng, 1, 60) * 86400000);
      const lastActivityAt = new Date(
        Math.min(now.getTime(), enrolledAt.getTime() + int(rng, 1, 20) * 86400000),
      );
      return {
        id: `seed_enrollment_${pad(index + 1)}`,
        sequenceId,
        contactId: contact.id,
        status: enrollmentStatuses[index % enrollmentStatuses.length],
        currentStep: int(rng, 1, 3),
        enrolledAt,
        lastActivityAt,
        isSeed: true,
        seedKey: `enrollment_${pad(index + 1)}`,
        seedDate,
      };
    }),
  });

  // Templates
  await prisma.emailTemplate.createMany({
    data: TEMPLATE_DEFINITIONS.map((template, index) => ({
      id: `seed_template_${index + 1}`,
      name: template.name,
      subject: template.subject,
      body: template.body,
      category: template.category,
      ownerId: users[0].id,
      isSeed: true,
      seedKey: `template_${index + 1}`,
      createdAt: new Date(now.getTime() - int(rng, 20, 200) * 86400000),
    })),
  });

  // Saved views
  await prisma.savedView.createMany({ data: buildSavedViews(users) });

  // Import history
  const importId = "seed_import_1";
  await prisma.import.create({
    data: {
      id: importId,
      name: "Fall home show leads.csv",
      objectType: "contact",
      fileName: "Fall home show leads.csv",
      status: "Complete",
      mode: "create",
      newRecords: 42,
      updatedRecords: 0,
      errors: 0,
      importedById: users[3].id,
      isSeed: true,
      seedKey: "import_1",
      createdAt: new Date(now.getTime() - 18 * 86400000),
    },
  });

  // Notifications for overdue work owned by the demo administrator
  const overdue = tasks.filter((task) => task.status === "open" && task.dueDate.getTime() < now.getTime());
  const notificationRows = overdue.slice(0, 5).map((task, index) => ({
    id: `seed_notification_${index + 1}`,
    userId: task.assigneeId,
    type: "task_overdue",
    title: `Overdue task: ${task.title}`,
    body: `Due ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(task.dueDate)}`,
    link: `/tasks?task=${task.id}`,
    read: index > 2,
    createdAt: new Date(now.getTime() - int(rng, 1, 6) * 86400000),
  }));
  if (notificationRows.length) await prisma.notification.createMany({ data: notificationRows });

  const auditRows = [
    { action: "seed.completed", entityType: "portal", entityId: null, summary: `Demo data seeded (version ${SEED_VERSION})`, actorId: users[0].id },
    { action: "import.completed", entityType: "import", entityId: importId, summary: "Imported Fall home show leads.csv — 42 new contacts", actorId: users[3].id },
    { action: "pipeline.updated", entityType: "pipeline", entityId: salesPipelineId, summary: "Sales Pipeline probabilities reviewed for Q4", actorId: users[0].id },
    { action: "sequence.created", entityType: "sequence", entityId: sequenceIds[1], summary: "Commercial outreach, warehouses sequence published", actorId: users[1].id },
    { action: "user.role_changed", entityType: "user", entityId: users[1].id, summary: "Marcus Oyelaran granted admin access", actorId: users[0].id },
  ];
  await prisma.auditLog.createMany({
    data: auditRows.map((row, index) => ({
      id: `seed_audit_${index + 1}`,
      ...row,
      createdAt: new Date(now.getTime() - int(rng, 1, 30) * 86400000),
    })),
  });

  // Last activity timestamps + AppSettings
  const lastActivity = new Map<string, Date>();
  for (const activity of activities) {
    for (const assoc of activity.associations) {
      const key = `${assoc.recordType}:${assoc.recordId}`;
      const current = lastActivity.get(key);
      if (!current || current.getTime() < activity.occurredAt.getTime()) {
        lastActivity.set(key, activity.occurredAt);
      }
    }
  }
  for (const contact of contacts) {
    const date = lastActivity.get(`contact:${contact.id}`);
    if (date) {
      await prisma.contact.update({ where: { id: contact.id }, data: { lastActivityAt: date } });
    }
  }
  for (const company of companies) {
    const date = lastActivity.get(`company:${company.id}`);
    const contactDate = contacts.find((contact) => contact.companyId === company.id);
    const fallback = contactDate ? lastActivity.get(`contact:${contactDate.id}`) : undefined;
    const value = date ?? fallback;
    if (value) {
      await prisma.company.update({ where: { id: company.id }, data: { lastActivityAt: value } });
    }
  }

  await prisma.appSetting.createMany({
    data: [
      { workspaceId, key: "seed.date", value: seedDate.toISOString() },
      { workspaceId, key: "seed.version", value: SEED_VERSION },
      { workspaceId, key: "seed.lastShift", value: seedDate.toISOString() },
    ],
  });

  return {
    seedDate: seedDate.toISOString(),
    counts: {
      users: users.length,
      companies: companies.length,
      contacts: contacts.length,
      deals: deals.length,
      tickets: tickets.length,
      tasks: tasks.length,
      activities: activities.length,
      conversations: inbox.conversations.length,
      messages: inbox.messages.length,
      sequences: SEQUENCE_DEFINITIONS.length,
      enrollments: enrollmentContacts.length,
      templates: TEMPLATE_DEFINITIONS.length,
    },
  };
}

function buildActivities(
  rng: Rng,
  contacts: SeedContact[],
  companies: SeedCompany[],
  deals: SeedDeal[],
  tickets: SeedTicket[],
  tasks: SeedTask[],
  users: SeedUser[],
  now: Date,
): SeedActivity[] {
  const activities: SeedActivity[] = [];
  const userById = new Map(users.map((user) => [user.id, user]));
  const companyById = new Map(companies.map((company) => [company.id, company]));
  const repName = (id: string | null | undefined) => (id ? userById.get(id)?.name ?? "Brightwave Solar" : "Brightwave Solar");
  let seq = 0;

  const nextId = () => {
    seq += 1;
    return { id: `seed_activity_${pad(seq, 4)}`, seedKey: `activity_${pad(seq, 4)}` };
  };

  const push = (options: {
    type: string;
    title: string;
    body?: string | null;
    subject?: string | null;
    direction?: string | null;
    outcome?: string | null;
    duration?: number | null;
    occurredAt: Date;
    ownerId: string | null;
    associations: Assoc[];
    comment?: boolean;
  }) => {
    const ids = nextId();
    const comments: SeedActivity["comments"] = [];
    if (options.comment) {
      const author = pick(rng, users);
      comments.push({
        authorName: author.name,
        authorId: author.id,
        body: pick(rng, [
          "Thanks for the detailed notes — I will pick this up while you are on site tomorrow.",
          "Flagging that the customer asked for the revised numbers by Friday.",
          "I added the file to the shared drive and tagged the install coordinator.",
          "Following this one. The utility approval usually lands the week after next.",
        ]),
      });
    }
    activities.push({
      ...ids,
      type: options.type,
      title: options.title,
      body: options.body ?? null,
      subject: options.subject ?? null,
      direction: options.direction ?? null,
      outcome: options.outcome ?? null,
      duration: options.duration ?? null,
      occurredAt: options.occurredAt,
      ownerId: options.ownerId,
      associations: options.associations,
      seedKey: ids.seedKey,
      comments,
    });
  };

  const assocForContact = (contact: SeedContact): Assoc[] => {
    const list: Assoc[] = [{ recordType: "contact", recordId: contact.id }];
    if (contact.companyId) list.push({ recordType: "company", recordId: contact.companyId });
    return list;
  };

  // 1. Deal history
  for (const deal of deals) {
    const contact = contacts.find((item) => item.id === deal.primaryContactId);
    if (!contact) continue;
    const company = deal.companyId ? companyById.get(deal.companyId) : undefined;
    const associations: Assoc[] = [
      { recordType: "deal", recordId: deal.id },
      { recordType: "contact", recordId: contact.id },
    ];
    if (company) associations.push({ recordType: "company", recordId: company.id });

    const isOpen = !deal.closedAt;
    const count = isOpen ? int(rng, 2, 6) : int(rng, 2, 3);
    const end = isOpen ? now : deal.closedAt ?? now;

    // Stage change entry for the current stage
    push({
      type: "stage_change",
      title: `Stage changed to ${deal.stageName}`,
      body: `${deal.name} moved to ${deal.stageName} (${deal.probability}% probability).`,
      occurredAt: new Date(
        Math.max(now.getTime() - 90 * 86400000, end.getTime() - int(rng, 1, 25) * 86400000),
      ),
      ownerId: deal.ownerId,
      associations,
      comment: chance(rng, 0.12),
    });

    for (let i = 0; i < count; i += 1) {
      const occurredAt = new Date(
        end.getTime() - int(rng, 0, isOpen ? 45 : 60) * 86400000 - int(rng, 0, 6) * 3600000,
      );
      if (occurredAt.getTime() > now.getTime()) continue;
      const ctx = contextFor(contact, company?.name, productFor(deal), repName(deal.ownerId), deal.amount);
      const type = pick(rng, ["note", "email", "call", "meeting", "note", "email"]);
      if (type === "email") {
        const content = emailContent(rng, ctx, reference(seq + 1));
        push({
          type: "email",
          title: content.subject,
          subject: content.subject,
          body: content.body,
          direction: "outbound",
          occurredAt,
          ownerId: deal.ownerId,
          associations,
          comment: chance(rng, 0.08),
        });
      } else if (type === "call") {
        const content = callContent(rng, ctx);
        push({
          type: "call",
          title: `Call — ${content.outcome}`,
          body: content.body,
          outcome: content.outcome,
          direction: chance(rng, 0.7) ? "outbound" : "inbound",
          duration: content.duration,
          occurredAt,
          ownerId: deal.ownerId,
          associations,
        });
      } else if (type === "meeting") {
        const content = meetingContent(rng, ctx);
        push({
          type: "meeting",
          title: content.title,
          body: content.body,
          duration: content.duration,
          occurredAt,
          ownerId: deal.ownerId,
          associations,
        });
      } else {
        const body = noteContent(rng, ctx);
        push({
          type: "note",
          title: body.split(".")[0].slice(0, 80),
          body,
          occurredAt,
          ownerId: deal.ownerId,
          associations,
          comment: chance(rng, 0.15),
        });
      }
    }
  }

  // 2. Contact-level activities (skip contacts with deal history to keep ~2,000)
  const contactsWithDeals = new Set(deals.map((deal) => deal.primaryContactId));
  for (const contact of contacts) {
    if (contactsWithDeals.has(contact.id)) continue;
    const company = contact.companyId ? companyById.get(contact.companyId) : undefined;
    const associations = assocForContact(contact);
    const occurrences = int(rng, 1, 2);
    for (let i = 0; i < occurrences; i += 1) {
      const occurredAt = new Date(now.getTime() - int(rng, 1, 150) * 86400000 - int(rng, 0, 8) * 3600000);
      const ctx = contextFor(contact, company?.name, "residential solar system", repName(contact.ownerId));
      const type = pick(rng, ["note", "email", "call", "note"]);
      if (type === "email") {
        const content = emailContent(rng, ctx, reference(seq + 1));
        push({
          type: "email",
          title: content.subject,
          subject: content.subject,
          body: content.body,
          direction: "outbound",
          occurredAt,
          ownerId: contact.ownerId,
          associations,
          comment: chance(rng, 0.05),
        });
      } else if (type === "call") {
        const content = callContent(rng, ctx);
        push({
          type: "call",
          title: `Call — ${content.outcome}`,
          body: content.body,
          outcome: content.outcome,
          direction: "outbound",
          duration: content.duration,
          occurredAt,
          ownerId: contact.ownerId,
          associations,
        });
      } else {
        const body = noteContent(rng, ctx);
        push({
          type: "note",
          title: body.split(".")[0].slice(0, 80),
          body,
          occurredAt,
          ownerId: contact.ownerId,
          associations,
        });
      }
    }
  }

  // 3. Lifecycle changes
  for (const contact of contacts.slice(0, 180)) {
    const occurredAt = new Date(now.getTime() - int(rng, 5, 200) * 86400000);
    push({
      type: "lifecycle_change",
      title: `Lifecycle stage changed to ${contact.lifecycleStage}`,
      body: `Lifecycle stage updated to ${contact.lifecycleStage}; lead status is ${contact.leadStatus}.`,
      occurredAt,
      ownerId: contact.ownerId,
      associations: assocForContact(contact),
    });
  }

  // 4. Ticket history
  for (const ticket of tickets) {
    const contact = contacts.find((item) => item.id === ticket.primaryContactId);
    if (!contact) continue;
    const associations: Assoc[] = [
      { recordType: "ticket", recordId: ticket.id },
      { recordType: "contact", recordId: contact.id },
    ];
    if (ticket.companyId) associations.push({ recordType: "company", recordId: ticket.companyId });
    const occurrences = int(rng, 1, 3);
    for (let i = 0; i < occurrences; i += 1) {
      const occurredAt = new Date(ticket.createdAt.getTime() + int(rng, 0, 6) * 86400000);
      if (occurredAt.getTime() > now.getTime()) continue;
      const ctx = contextFor(contact, ticket.companyId ? companyById.get(ticket.companyId)?.name : undefined, "solar system", repName(ticket.ownerId));
      if (i === 0) {
        push({
          type: "note",
          title: `Ticket created — ${ticket.category}`,
          body: ticket.description,
          occurredAt,
          ownerId: ticket.ownerId,
          associations,
        });
      } else {
        const content = callContent(rng, ctx);
        push({
          type: "call",
          title: `Support call — ${content.outcome}`,
          body: content.body,
          outcome: content.outcome,
          direction: "inbound",
          duration: content.duration,
          occurredAt,
          ownerId: ticket.ownerId,
          associations,
        });
      }
    }
  }

  // 5. Task completions
  for (const task of tasks) {
    if (task.status !== "completed" || !task.completedAt) continue;
    const contact = task.contactId ? contacts.find((item) => item.id === task.contactId) : undefined;
    const associations: Assoc[] = [];
    if (contact) associations.push(...assocForContact(contact));
    if (task.companyId) associations.push({ recordType: "company", recordId: task.companyId });
    if (!associations.length) continue;
    push({
      type: "task_completion",
      title: `Task completed: ${task.title}`,
      body: `Completed by ${repName(task.assigneeId)}.`,
      occurredAt: task.completedAt,
      ownerId: task.assigneeId,
      associations,
    });
  }

  // 6. Fill to approximately 2,000 activities with additional historical notes.
  let guard = 0;
  while (activities.length < 2000 && guard < 4000) {
    guard += 1;
    const contact = pick(rng, contacts);
    const company = contact.companyId ? companyById.get(contact.companyId) : undefined;
    const occurredAt = new Date(now.getTime() - int(rng, 30, 640) * 86400000);
    const ctx = contextFor(contact, company?.name, "residential solar system", repName(contact.ownerId));
    if (chance(rng, 0.4)) {
      const content = emailContent(rng, ctx, reference(activities.length + 5000));
      push({
        type: "email",
        title: content.subject,
        subject: content.subject,
        body: content.body,
        direction: "outbound",
        occurredAt,
        ownerId: contact.ownerId,
        associations: assocForContact(contact),
      });
    } else if (chance(rng, 0.5)) {
      const content = callContent(rng, ctx);
      push({
        type: "call",
        title: `Call — ${content.outcome}`,
        body: content.body,
        outcome: content.outcome,
        direction: "outbound",
        duration: content.duration,
        occurredAt,
        ownerId: contact.ownerId,
        associations: assocForContact(contact),
      });
    } else {
      const body = noteContent(rng, ctx);
      push({
        type: "note",
        title: body.split(".")[0].slice(0, 80),
        body,
        occurredAt,
        ownerId: contact.ownerId,
        associations: assocForContact(contact),
      });
    }
  }

  return activities;
}

function buildInbox(rng: Rng, contacts: SeedContact[], users: SeedUser[], now: Date) {
  const conversations: Prisma.ConversationCreateManyInput[] = [];
  const messages: Prisma.MessageCreateManyInput[] = [];
  const customers = customerCandidates(contacts);
  const channels = [...Array(14).fill("email"), ...Array(6).fill("chat"), ...Array(4).fill("form")] as string[];

  for (let i = 0; i < 24; i += 1) {
    const id = `seed_conversation_${pad(i + 1)}`;
    const contact = pick(rng, customers);
    const channel = channels[i];
    const unread = i < 5;
    const closed = i % 5 === 4 && i >= 5;
    const assigned = i % 7 !== 0;
    const assignee = pick(rng, users.slice(2));
    const count = int(rng, 2, 6);
    const baseDays = int(rng, 0, 20);
    const start = new Date(now.getTime() - (baseDays + 2) * 86400000);
    let lastMessageAt = start;
    for (let m = 0; m < count; m += 1) {
      const createdAt = new Date(start.getTime() + m * int(rng, 2, 20) * 3600000);
      const safeCreatedAt = createdAt.getTime() > now.getTime() ? new Date(now.getTime() - 60000) : createdAt;
      lastMessageAt = safeCreatedAt;
      const inbound = m % 2 === 0;
      const body = inbound
        ? INBOUND_MESSAGES[(i + m) % INBOUND_MESSAGES.length]
        : OUTBOUND_MESSAGES[(i + m) % OUTBOUND_MESSAGES.length];
      messages.push({
        id: `seed_message_${pad(i + 1)}_${m + 1}`,
        conversationId: id,
        direction: inbound ? "inbound" : "outbound",
        kind: "email",
        body,
        authorName: inbound ? `${contact.firstName} ${contact.lastName}` : repNameFor(users, assigned ? assignee.id : users[0].id),
        authorId: inbound ? null : assigned ? assignee.id : users[0].id,
        isSeed: true,
        seedKey: `message_${pad(i + 1)}_${m + 1}`,
        seedDate: now,
        createdAt: safeCreatedAt,
      });
    }
    conversations.push({
      id,
      subject: CONVERSATION_SUBJECTS[i % CONVERSATION_SUBJECTS.length],
      channel,
      status: closed ? "closed" : "open",
      assigneeId: assigned ? assignee.id : null,
      contactId: contact.id,
      unread: unread && !closed,
      lastMessageAt,
      isSeed: true,
      seedKey: `conversation_${pad(i + 1)}`,
      seedDate: now,
      createdAt: start,
    });
  }

  return { conversations, messages };
}

function repNameFor(users: SeedUser[], id: string): string {
  return users.find((user) => user.id === id)?.name ?? "Brightwave Solar";
}

function buildSavedViews(users: SeedUser[]): Prisma.SavedViewCreateManyInput[] {
  const rows: Prisma.SavedViewCreateManyInput[] = [];
  const add = (objectType: string, name: string, filters: unknown[], columns: string[], extra: Partial<Prisma.SavedViewCreateManyInput> = {}) => {
    rows.push({
      id: `seed_view_${objectType}_${rows.length + 1}`,
      objectType,
      name,
      filters: JSON.stringify(filters),
      sort: "createdAt",
      dir: "desc",
      columns: JSON.stringify(columns),
      columnOrder: JSON.stringify(columns),
      isSeed: true,
      seedKey: `${objectType}_view_${rows.length + 1}`,
      ...extra,
    });
  };

  add(
    "contact",
    "All contacts",
    [],
    ["name", "email", "phone", "owner", "company", "lastActivity", "leadStatus", "lifecycleStage", "createDate"],
    { isDefault: true },
  );
  add(
    "contact",
    "My contacts",
    [{ field: "ownerId", op: "eq", value: "$me" }],
    ["name", "email", "phone", "company", "lastActivity", "leadStatus", "lifecycleStage"],
  );
  add(
    "contact",
    "Homeowners",
    [{ field: "isHomeowner", op: "eq", value: "true" }],
    ["name", "email", "phone", "owner", "lastActivity", "leadStatus", "lifecycleStage"],
  );
  add(
    "contact",
    "Commercial leads",
    [{ field: "isHomeowner", op: "eq", value: "false" }],
    ["name", "email", "phone", "company", "owner", "lifecycleStage"],
  );
  add(
    "contact",
    "Customers",
    [{ field: "lifecycleStage", op: "in", value: "Customer,Evangelist" }],
    ["name", "email", "phone", "company", "owner", "lastActivity"],
  );

  add("company", "All companies", [], ["name", "owner", "createDate", "phone", "lastActivity", "city", "industry", "contacts"], { isDefault: true });
  add("company", "My companies", [{ field: "ownerId", op: "eq", value: "$me" }], ["name", "owner", "city", "industry", "lastActivity"]);
  add(
    "company",
    "Commercial customers",
    [{ field: "industry", op: "notIn", value: "Property management" }],
    ["name", "industry", "city", "owner", "lastActivity"],
  );

  add("deal", "All deals", [], ["name", "stage", "closeDate", "owner", "amount", "company", "priority", "createDate"], { isDefault: true });
  add("deal", "My deals", [{ field: "ownerId", op: "eq", value: "$me" }], ["name", "stage", "closeDate", "amount", "company", "priority"]);
  add("deal", "Closing this month", [{ field: "closeDate", op: "thisMonth", value: "" }], ["name", "stage", "closeDate", "owner", "amount"]);

  add("ticket", "All tickets", [], ["name", "status", "priority", "owner", "createDate", "source", "contact", "category"], { isDefault: true });
  add("ticket", "My open tickets", [{ field: "ownerId", op: "eq", value: "$me" }, { field: "status", op: "neq", value: "Closed" }], ["name", "status", "priority", "contact", "createDate"]);
  add("ticket", "High priority", [{ field: "priority", op: "eq", value: "High" }], ["name", "status", "priority", "owner", "createDate"]);

  add("task", "All tasks", [], ["title", "status", "dueDate", "type", "priority", "assignee", "queue", "contact"], { isDefault: true });
  add("task", "Due today", [{ field: "dueDate", op: "dueToday", value: "" }], ["title", "type", "priority", "assignee", "queue", "contact"]);
  add("task", "Overdue", [{ field: "dueDate", op: "overdue", value: "" }], ["title", "dueDate", "type", "priority", "assignee", "contact"]);
  add("task", "Upcoming", [{ field: "dueDate", op: "upcoming", value: "" }], ["title", "dueDate", "type", "priority", "assignee", "contact"]);

  return rows;
}

export async function seedIfEmpty(): Promise<SeedResult | null> {
  const pipelineCount = await prisma.pipeline.count();
  if (pipelineCount > 0) return null;
  return seedDatabase();
}

export { clearDemoData };
