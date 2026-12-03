import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

export const RECORD_TYPES = ["contact", "company", "deal", "ticket"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

export type AssociationInput = { recordType: RecordType; recordId: string };

export function isRecordType(value: string): value is RecordType {
  return (RECORD_TYPES as readonly string[]).includes(value);
}

export async function touchLastActivity(associations: AssociationInput[]) {
  const now = new Date();
  const contactIds = associations.filter((item) => item.recordType === "contact").map((item) => item.recordId);
  const companyIds = associations.filter((item) => item.recordType === "company").map((item) => item.recordId);
  if (contactIds.length) {
    await prisma.contact.updateMany({ where: { id: { in: contactIds } }, data: { lastActivityAt: now } });
  }
  if (companyIds.length) {
    await prisma.company.updateMany({ where: { id: { in: companyIds } }, data: { lastActivityAt: now } });
  }
}

export type CreateActivityInput = {
  type: string;
  title: string;
  body?: string | null;
  subject?: string | null;
  direction?: string | null;
  outcome?: string | null;
  duration?: number | null;
  occurredAt?: Date;
  ownerId?: string | null;
  meta?: unknown;
  associations: AssociationInput[];
};

export async function createActivity(input: CreateActivityInput) {
  const associations = dedupe(input.associations);
  const activity = await prisma.activity.create({
    data: {
      type: input.type,
      title: input.title.slice(0, 240),
      body: input.body ?? null,
      subject: input.subject ?? null,
      direction: input.direction ?? null,
      outcome: input.outcome ?? null,
      duration: input.duration ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      ownerId: input.ownerId ?? null,
      meta: input.meta ? JSON.stringify(input.meta) : null,
      associations: {
        create: associations.map((assoc) => ({
          recordType: assoc.recordType,
          recordId: assoc.recordId,
        })),
      },
    },
    include: { associations: true },
  });
  await touchLastActivity(associations);
  return activity;
}

export function dedupe(items: AssociationInput[]): AssociationInput[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.recordType}:${item.recordId}`;
    if (!item.recordId || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type RawActivity = Prisma.ActivityGetPayload<{
  include: {
    owner: { select: { id: true; name: true; image: true } };
    comments: true;
    associations: true;
  };
}>;

export type EnrichedActivity = RawActivity & {
  ownerName: string | null;
  associationLabels: { recordType: string; recordId: string; label: string }[];
  comments: (RawActivity["comments"][number] & { authorName: string })[];
};

export async function enrichActivities(activities: RawActivity[]): Promise<EnrichedActivity[]> {
  const ids: Record<RecordType, Set<string>> = {
    contact: new Set(),
    company: new Set(),
    deal: new Set(),
    ticket: new Set(),
  };
  for (const activity of activities) {
    for (const assoc of activity.associations) {
      if (isRecordType(assoc.recordType)) ids[assoc.recordType].add(assoc.recordId);
    }
  }

  const [contacts, companies, deals, tickets] = await Promise.all([
    ids.contact.size
      ? prisma.contact.findMany({
          where: { id: { in: [...ids.contact] } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [],
    ids.company.size
      ? prisma.company.findMany({ where: { id: { in: [...ids.company] } }, select: { id: true, name: true } })
      : [],
    ids.deal.size ? prisma.deal.findMany({ where: { id: { in: [...ids.deal] } }, select: { id: true, name: true } }) : [],
    ids.ticket.size
      ? prisma.ticket.findMany({ where: { id: { in: [...ids.ticket] } }, select: { id: true, name: true } })
      : [],
  ]);

  const labels = new Map<string, string>();
  for (const contact of contacts) labels.set(`contact:${contact.id}`, `${contact.firstName} ${contact.lastName}`);
  for (const company of companies) labels.set(`company:${company.id}`, company.name);
  for (const deal of deals) labels.set(`deal:${deal.id}`, deal.name);
  for (const ticket of tickets) labels.set(`ticket:${ticket.id}`, ticket.name);

  return activities.map((activity) => ({
    ...activity,
    ownerName: activity.owner?.name ?? null,
    associationLabels: activity.associations.map((assoc) => ({
      recordType: assoc.recordType,
      recordId: assoc.recordId,
      label: labels.get(`${assoc.recordType}:${assoc.recordId}`) ?? "",
    })),
    comments: activity.comments.map((comment) => ({ ...comment, authorName: comment.authorName })),
  }));
}

export async function getTimeline(options: {
  recordType: RecordType;
  recordId: string;
  search?: string;
  type?: string;
  take?: number;
}) {
  const where: Prisma.ActivityWhereInput = {
    associations: { some: { recordType: options.recordType, recordId: options.recordId } },
  };
  if (options.type && options.type !== "all") {
    if (options.type === "tasks") {
      where.type = { in: ["task", "task_completion"] };
    } else if (options.type === "emails") {
      where.type = "email";
    } else if (options.type === "calls") {
      where.type = "call";
    } else if (options.type === "meetings") {
      where.type = "meeting";
    } else if (options.type === "notes") {
      where.type = "note";
    } else {
      where.type = options.type;
    }
  }
  if (options.search) {
    where.OR = [
      { title: { contains: options.search } },
      { body: { contains: options.search } },
      { subject: { contains: options.search } },
    ];
  }

  const activities = await prisma.activity.findMany({
    where,
    orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
    take: options.take ?? 300,
    include: {
      owner: { select: { id: true, name: true, image: true } },
      comments: { orderBy: { createdAt: "asc" } },
      associations: true,
    },
  });
  return enrichActivities(activities);
}
