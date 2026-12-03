import {
  BASE_COMPANIES,
  CITIES,
  COMPANY_PREFIXES,
  COMPANY_SUFFIXES,
  FIRST_NAMES,
  INDUSTRIES,
  LAST_NAMES,
  LEAD_STATUSES,
  PRIORITIES,
  STREETS,
  TICKET_CATEGORIES,
  TICKET_SOURCES,
  TITLES,
} from "./dataset";
import { TICKET_TEMPLATES } from "./content";
import { chance, int, pad, pick, pickMany, slugify, weighted, type Rng } from "./random";

export type SeedUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  jobTitle: string;
  teamId: string;
};

export type SeedCompany = {
  id: string;
  name: string;
  domain: string;
  phone: string;
  industry: string;
  city: string;
  description: string;
  employeeCount: number;
  ownerId: string;
  seedKey: string;
};

export type SeedContact = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  title: string;
  city: string;
  address: string;
  isHomeowner: boolean;
  lifecycleStage: string;
  leadStatus: string;
  ownerId: string;
  companyId?: string;
  companyName?: string;
  seedKey: string;
};

export type DealKind = "residential" | "battery" | "ev" | "commercial";

export type SeedDeal = {
  id: string;
  name: string;
  amount: number;
  stageId: string;
  stageName: string;
  probability: number;
  closeDate: Date;
  closedAt: Date | null;
  lostReason: string | null;
  priority: string;
  ownerId: string;
  primaryContactId: string;
  companyId?: string;
  kind: DealKind;
  seedKey: string;
};

export type SeedTicket = {
  id: string;
  name: string;
  description: string;
  status: string;
  priority: string;
  ownerId: string;
  source: string;
  category: string;
  primaryContactId: string;
  companyId?: string;
  createdAt: Date;
  closedAt: Date | null;
  seedKey: string;
};

export type SeedTask = {
  id: string;
  title: string;
  status: string;
  dueDate: Date;
  dueTime: string;
  type: string;
  priority: string;
  queueName: string;
  assigneeId: string;
  contactId?: string;
  companyId?: string;
  notes: string;
  completedAt: Date | null;
  createdAt: Date;
  seedKey: string;
};

const AREA_CODES = ["916", "279", "530", "707", "209"];

function phone(rng: Rng): string {
  return `(${pick(rng, AREA_CODES)}) 555-01${pad(int(rng, 0, 99), 2)}`;
}

function ownerId(rng: Rng, users: SeedUser[], danaWeight = 0.7): string {
  const dana = users[0];
  return rng() < danaWeight ? dana.id : pick(rng, users.slice(1)).id;
}

export function buildCompanies(rng: Rng, users: SeedUser[]): SeedCompany[] {
  const rows: SeedCompany[] = [];
  const usedNames = new Set<string>();
  const usedDomains = new Set<string>();

  const add = (name: string, industry: string, city: string, description: string) => {
    if (usedNames.has(name)) return false;
    usedNames.add(name);
    let domain = `${slugify(name)}.example`;
    let suffix = 2;
    while (usedDomains.has(domain)) {
      domain = `${slugify(name)}-${suffix}.example`;
      suffix += 1;
    }
    usedDomains.add(domain);
    rows.push({
      id: `seed_company_${pad(rows.length + 1)}`,
      name,
      domain,
      phone: phone(rng),
      industry,
      city,
      description,
      employeeCount: int(rng, 8, 480),
      ownerId: ownerId(rng, users, 0.45),
      seedKey: `company_${pad(rows.length + 1)}`,
    });
    return true;
  };

  for (const company of BASE_COMPANIES) {
    add(company.name, company.industry, company.city, company.description);
  }

  const combos: { name: string; suffix: string }[] = [];
  for (const prefix of COMPANY_PREFIXES) {
    for (const suffix of COMPANY_SUFFIXES) {
      combos.push({ name: `${prefix} ${suffix}`, suffix });
    }
  }
  // Deterministic shuffle
  for (let i = combos.length - 1; i > 0; i -= 1) {
    const j = int(rng, 0, i);
    [combos[i], combos[j]] = [combos[j], combos[i]];
  }

  const industryFor = (suffix: string): string => {
    if (/Dental|Medical|Pediatric|Wellness/.test(suffix)) return "Healthcare";
    if (/Farms|Almond/.test(suffix)) return "Agriculture";
    if (/Logistics|Distribution|Storage/.test(suffix)) return "Logistics";
    if (/Brewing|Restaurant/.test(suffix)) return "Food & beverage";
    if (/Manufacturing|Packaging|Roofing|HVAC|Construction/.test(suffix)) return "Manufacturing";
    if (/Realty|Property/.test(suffix)) return "Property management";
    if (/Retail/.test(suffix)) return "Retail";
    if (/Academy/.test(suffix)) return "Education";
    if (/Insurance/.test(suffix)) return "Financial services";
    if (/Auto/.test(suffix)) return "Automotive";
    return pick(rng, INDUSTRIES);
  };

  let cursor = 0;
  while (rows.length < 120 && cursor < combos.length) {
    const combo = combos[cursor];
    cursor += 1;
    const city = pick(rng, CITIES);
    add(
      combo.name,
      industryFor(combo.suffix),
      city,
      `${combo.name} is a ${city.toLowerCase()} business in the ${industryFor(combo.suffix).toLowerCase()} sector.`,
    );
  }

  return rows;
}

export function buildContacts(rng: Rng, users: SeedUser[], companies: SeedCompany[]): SeedContact[] {
  const rows: SeedContact[] = [];
  const usedEmails = new Set<string>();
  const usedPhones = new Set<string>();

  const uniquePhone = () => {
    for (let i = 0; i < 50; i += 1) {
      const value = phone(rng);
      if (!usedPhones.has(value)) {
        usedPhones.add(value);
        return value;
      }
    }
    return phone(rng);
  };

  const uniqueEmail = (base: string, domain: string) => {
    let candidate = `${base}@${domain}`;
    let counter = 2;
    while (usedEmails.has(candidate)) {
      candidate = `${base}${counter}@${domain}`;
      counter += 1;
    }
    usedEmails.add(candidate);
    return candidate;
  };

  let contactNumber = 0;
  // 230 company-linked contacts
  for (let i = 0; i < 230; i += 1) {
    const company = companies[i % companies.length];
    const first = pick(rng, FIRST_NAMES);
    const last = pick(rng, LAST_NAMES);
    const local = `${slugify(first)}.${slugify(last)}`;
    const email = uniqueEmail(local, company.domain);
    contactNumber += 1;
    rows.push({
      id: `seed_contact_${pad(contactNumber)}`,
      firstName: first,
      lastName: last,
      email,
      phone: uniquePhone(),
      title: pick(rng, TITLES.filter((title) => title !== "Homeowner")),
      city: company.city,
      address: `${int(rng, 100, 9899)} ${pick(rng, STREETS)}`,
      isHomeowner: false,
      lifecycleStage: "Lead",
      leadStatus: "Open",
      ownerId: ownerId(rng, users),
      companyId: company.id,
      companyName: company.name,
      seedKey: `contact_${pad(contactNumber)}`,
    });
  }

  // 170 homeowners
  const homeownerDomains = ["inbox.example", "mail.example", "homemail.example"];
  for (let i = 0; i < 170; i += 1) {
    const first = pick(rng, FIRST_NAMES);
    const last = pick(rng, LAST_NAMES);
    const local = `${slugify(first)}.${slugify(last)}`;
    const email = uniqueEmail(local, pick(rng, homeownerDomains));
    contactNumber += 1;
    rows.push({
      id: `seed_contact_${pad(contactNumber)}`,
      firstName: first,
      lastName: last,
      email,
      phone: uniquePhone(),
      title: "Homeowner",
      city: pick(rng, CITIES),
      address: `${int(rng, 100, 9899)} ${pick(rng, STREETS)}`,
      isHomeowner: true,
      lifecycleStage: "Lead",
      leadStatus: "New",
      ownerId: ownerId(rng, users),
      seedKey: `contact_${pad(contactNumber)}`,
    });
  }

  return rows;
}

type StageRef = { id: string; name: string; probability: number; isClosedWon: boolean; isClosedLost: boolean };

function utcDate(year: number, month: number, day: number, hour = 10, minute = 0): Date {
  return new Date(Date.UTC(year, month, day, hour, minute, 0, 0));
}

export function buildDeals(
  rng: Rng,
  users: SeedUser[],
  contacts: SeedContact[],
  stages: StageRef[],
  now: Date,
): SeedDeal[] {
  const rows: SeedDeal[] = [];
  const contactsById = new Map(contacts.map((contact) => [contact.id, contact]));
  const stage = (name: string) => {
    const found = stages.find((item) => item.name === name);
    if (!found) throw new Error(`Missing stage ${name}`);
    return found;
  };

  const homeownerContacts = contacts.filter((contact) => contact.isHomeowner);
  const companyContacts = contacts.filter((contact) => !contact.isHomeowner);

  const amountFor = (kind: DealKind): number => {
    if (kind === "commercial") return int(rng, 19, 104) * 5000;
    if (kind === "battery") return int(rng, 110, 190) * 100;
    if (kind === "ev") return int(rng, 70, 420) * 100;
    return int(rng, 180, 640) * 100;
  };

  const dealName = (kind: DealKind, contact: SeedContact, companyName?: string): string => {
    if (kind === "commercial") {
      const label = pick(rng, ["rooftop solar", "solar + storage", "warehouse solar", "carport solar"]);
      return `${companyName ?? "Commercial site"} — ${label}`;
    }
    if (kind === "battery") return `${contact.lastName} residence — home battery retrofit`;
    if (kind === "ev") return `${contact.lastName} residence — EV charging install`;
    const kw = (int(rng, 40, 140) / 10).toFixed(1);
    return `${contact.lastName} residence — ${kw} kW solar`;
  };

  const makeDeal = (options: {
    kind: DealKind;
    stageName: string;
    closeDate: Date;
    closedAt?: Date | null;
    lostReason?: string | null;
    suffix: string;
  }): SeedDeal => {
    const isCommercial = options.kind === "commercial";
    const commercialContacts = companyContacts.filter((item) => item.companyId);
    const contact = isCommercial
      ? pick(rng, commercialContacts.length ? commercialContacts : companyContacts)
      : pick(rng, homeownerContacts);
    const matchedCompany = isCommercial && contact.companyId
      ? { id: contact.companyId, name: contact.companyName ?? "" }
      : undefined;
    const stageRef = stage(options.stageName);
    const amount = amountFor(options.kind);
    const id = `seed_deal_${options.suffix}`;
    return {
      id,
      name: dealName(options.kind, contactsById.get(contact.id) ?? contact, matchedCompany?.name),
      amount,
      stageId: stageRef.id,
      stageName: stageRef.name,
      probability: stageRef.probability,
      closeDate: options.closeDate,
      closedAt: options.closedAt ?? null,
      lostReason: options.lostReason ?? null,
      priority: weighted(rng, [
        ["High", 3],
        ["Medium", 5],
        ["Low", 2],
      ]),
      ownerId: contact.ownerId ?? users[0].id,
      primaryContactId: contact.id,
      companyId: matchedCompany?.id,
      kind: options.kind,
      seedKey: `deal_${options.suffix}`,
    };
  };

  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  // 18 closed-won deals, at least one per month over the last 12 months.
  for (let i = 0; i < 18; i += 1) {
    const monthOffset = i % 12;
    const monthIndex = month - monthOffset;
    const ref = new Date(Date.UTC(year, monthIndex, 1));
    const isCurrentMonth = monthOffset === 0;
    const maxDay = isCurrentMonth ? Math.max(1, now.getUTCDate() - 1) : 24;
    const day = int(rng, 2, Math.min(24, maxDay));
    const closedAt = utcDate(ref.getUTCFullYear(), ref.getUTCMonth(), day, int(rng, 9, 16), 30);
    const safeClosedAt = closedAt.getTime() > now.getTime() ? new Date(now.getTime() - 86400000) : closedAt;
    const kind: DealKind = i < 8 ? "commercial" : "residential";
    rows.push(
      makeDeal({
        kind,
        stageName: "Closed won",
        closeDate: safeClosedAt,
        closedAt: safeClosedAt,
        suffix: `won_${pad(i + 1, 2)}`,
      }),
    );
  }

  // 10 closed-lost deals within the last 120 days.
  for (let i = 0; i < 10; i += 1) {
    const daysAgo = int(rng, 20, 120);
    const closedAt = new Date(now.getTime() - daysAgo * 86400000);
    rows.push(
      makeDeal({
        kind: i < 2 ? "commercial" : "residential",
        stageName: "Closed lost",
        closeDate: closedAt,
        closedAt,
        lostReason: pick(rng, ["Went with a competitor", "Budget", "Timing", "Roof not suitable", "No response"]),
        suffix: `lost_${pad(i + 1, 2)}`,
      }),
    );
  }

  // 52 open deals: 12 / 12 / 11 / 9 / 8
  const openPlan: { stageName: string; count: number; overdue: number }[] = [
    { stageName: "Appointment scheduled", count: 12, overdue: 0 },
    { stageName: "Qualified to buy", count: 12, overdue: 0 },
    { stageName: "Presentation scheduled", count: 11, overdue: 0 },
    { stageName: "Decision maker bought-in", count: 9, overdue: 2 },
    { stageName: "Contract sent", count: 8, overdue: 2 },
  ];
  let openIndex = 0;
  for (const plan of openPlan) {
    for (let i = 0; i < plan.count; i += 1) {
      openIndex += 1;
      const overdue = i < plan.overdue;
      const daysOffset = overdue ? -int(rng, 1, 3) : int(rng, 3, 90);
      const closeDate = new Date(now.getTime() + daysOffset * 86400000);
      rows.push(
        makeDeal({
          kind: openIndex <= 12 ? "commercial" : "residential",
          stageName: plan.stageName,
          closeDate,
          suffix: `open_${pad(openIndex, 2)}`,
        }),
      );
    }
  }

  // Battery and EV variety for residential deals while keeping the exact 80 total.
  return rows.slice(0, 80).map((deal, index) => {
    if (deal.kind === "residential" && index % 7 === 0) {
      const contact = contactsById.get(deal.primaryContactId);
      if (contact) {
        const kind: DealKind = index % 14 === 0 ? "battery" : "ev";
        const amount = amountFor(kind);
        return {
          ...deal,
          kind,
          amount,
          name: `${contact.lastName} residence — ${
            kind === "battery" ? "home battery retrofit" : "EV charging install"
          }`,
        };
      }
    }
    return deal;
  });
}

export function applyLifecycles(rng: Rng, contacts: SeedContact[], deals: SeedDeal[]): void {
  const won = new Set(deals.filter((deal) => deal.stageName === "Closed won").map((deal) => deal.primaryContactId));
  const open = new Set(
    deals
      .filter((deal) => !deal.closedAt)
      .map((deal) => deal.primaryContactId),
  );
  const wonCount = new Map<string, number>();
  for (const deal of deals) {
    if (deal.stageName === "Closed won") {
      wonCount.set(deal.primaryContactId, (wonCount.get(deal.primaryContactId) ?? 0) + 1);
    }
  }

  for (const contact of contacts) {
    if (won.has(contact.id)) {
      contact.lifecycleStage = (wonCount.get(contact.id) ?? 0) > 1 || chance(rng, 0.25) ? "Evangelist" : "Customer";
      contact.leadStatus = "Connected";
    } else if (open.has(contact.id)) {
      contact.lifecycleStage = "Opportunity";
      contact.leadStatus = "Open deal";
    } else {
      contact.lifecycleStage = weighted(rng, [
        ["Subscriber", 1],
        ["Lead", 4],
        ["Marketing qualified lead", 3],
        ["Sales qualified lead", 2],
        ["Customer", 2],
      ]);
      contact.leadStatus = pick(rng, LEAD_STATUSES);
    }
  }
}

export function buildTickets(
  rng: Rng,
  users: SeedUser[],
  contacts: SeedContact[],
  now: Date,
): SeedTicket[] {
  const statusPlan = [
    { status: "New", count: 14 },
    { status: "Waiting on contact", count: 12 },
    { status: "Waiting on us", count: 16 },
    { status: "Closed", count: 18 },
  ];
  const customers = contacts.filter(
    (contact) => contact.lifecycleStage === "Customer" || contact.lifecycleStage === "Evangelist",
  );
  const supportUsers = users.filter((user) => ["Hannah Kowalski", "Jordan Ellery"].includes(user.name));
  const rows: SeedTicket[] = [];
  let index = 0;

  for (const plan of statusPlan) {
    for (let i = 0; i < plan.count; i += 1) {
      index += 1;
      const contact = pick(rng, customers);
      const category = pick(rng, TICKET_CATEGORIES);
      const subjects = TICKET_TEMPLATES[category];
      const createdAt = new Date(now.getTime() - int(rng, 0, 120) * 86400000);
      const closed = plan.status === "Closed";
      rows.push({
        id: `seed_ticket_${pad(index)}`,
        name: pick(rng, subjects),
        description: pick(rng, [
          "Customer reports the issue began after a brief utility outage. They have already tried power cycling the equipment and the monitoring app still shows the fault.",
          "Customer called the support line and provided photos of the equipment label and the monitoring screen. They would like a callback with next steps.",
          "The customer is planning a home sale and needs documentation before closing. Please confirm what can be transferred to the new owner.",
          "This came in through the website chat on a Sunday evening. The customer is asking whether this is expected behavior or something we need to inspect.",
          "Customer would like this reviewed before the next billing cycle. They have been a customer for three years and are otherwise happy with the system.",
        ]),
        status: plan.status,
        priority: weighted(rng, [
          ["High", 3],
          ["Medium", 4],
          ["Low", 3],
        ]),
        ownerId: rng() < 0.78 ? pick(rng, supportUsers).id : pick(rng, users).id,
        source: pick(rng, TICKET_SOURCES),
        category,
        primaryContactId: contact.id,
        companyId: contact.companyId,
        createdAt,
        closedAt: closed ? new Date(Math.min(now.getTime(), createdAt.getTime() + int(rng, 1, 14) * 86400000)) : null,
        seedKey: `ticket_${pad(index)}`,
      });
    }
  }
  return rows;
}

export function buildTasks(rng: Rng, users: SeedUser[], contacts: SeedContact[], now: Date): SeedTask[] {
  const dana = users[0];
  const rows: SeedTask[] = [];
  const titles = [
    "Call about the revised proposal",
    "Send the production estimate",
    "Confirm the site survey window",
    "Follow up on the battery sizing",
    "Email the interconnection checklist",
    "Check in after the install",
    "Review the financing comparison",
    "Schedule the roof measurement",
    "Send the warranty documents",
    "Ask about the utility true-up",
    "Prepare the commercial site walkthrough",
    "Confirm the EV charger load calculation",
    "Follow up on the referral",
    "Send the post-install monitoring guide",
    "Call about the annual maintenance plan",
    "Check the monitoring alert",
  ];
  const queues = ["Hot leads", "Site surveys", "Renewals"] as const;
  const typePlan = ["Call", "Email", "To-do"] as const;

  const addTask = (options: {
    status: "open" | "completed";
    dueDate: Date;
    completedAt?: Date | null;
  }) => {
    const index = rows.length + 1;
    const assignee = rng() < 0.36 ? dana : pick(rng, users.slice(1));
    const contact = pick(rng, contacts);
    rows.push({
      id: `seed_task_${pad(index)}`,
      title: pick(rng, titles),
      status: options.status,
      dueDate: options.dueDate,
      dueTime: pick(rng, ["09:00", "10:30", "13:00", "14:30", "16:00"]),
      type: pick(rng, typePlan),
      priority: weighted(rng, [
        ["High", 3],
        ["Medium", 5],
        ["Low", 2],
      ]),
      queueName: pick(rng, queues),
      assigneeId: assignee.id,
      contactId: contact.id,
      companyId: contact.companyId,
      notes: chance(rng, 0.4) ? "Reference the latest proposal and confirm the decision timeline." : "",
      completedAt: options.completedAt ?? null,
      createdAt: new Date(now.getTime() - int(rng, 5, 80) * 86400000),
      seedKey: `task_${pad(index)}`,
    });
  };

  // 35 completed
  for (let i = 0; i < 35; i += 1) {
    const daysAgo = int(rng, 1, 60);
    const dueDate = new Date(now.getTime() - daysAgo * 86400000);
    addTask({
      status: "completed",
      dueDate,
      completedAt: new Date(dueDate.getTime() + int(rng, 1, 20) * 3600000),
    });
  }

  // 12 overdue open
  for (let i = 0; i < 12; i += 1) {
    addTask({
      status: "open",
      dueDate: new Date(now.getTime() - int(rng, 2, 20) * 86400000),
    });
  }

  // 8 due today
  for (let i = 0; i < 8; i += 1) {
    addTask({ status: "open", dueDate: new Date(now.getTime()) });
  }

  // Remaining 55 open, due within three weeks
  for (let i = 0; i < 55; i += 1) {
    addTask({
      status: "open",
      dueDate: new Date(now.getTime() + int(rng, 1, 21) * 86400000),
    });
  }

  return rows;
}

export function customerCandidates(contacts: SeedContact[]) {
  return contacts.filter(
    (contact) => contact.lifecycleStage === "Customer" || contact.lifecycleStage === "Evangelist",
  );
}

export { pickMany };
