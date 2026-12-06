import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { setWorkspacePlan } from "../src/services/entitlements";
import { addBusinessMinutes, parseBusinessHours, runSlaMonitor } from "../src/services/mailboxRouting";
import { getTestServer } from "./helpers";

const schedule = parseBusinessHours(
  JSON.stringify({ days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }),
);

describe("business-hour SLA math", () => {
  it("ignores invalid schedules instead of guessing", () => {
    expect(parseBusinessHours(null)).toBeNull();
    expect(parseBusinessHours("not json")).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ days: [], start: "09:00", end: "17:00" }))).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ days: [1], start: "17:00", end: "09:00" }))).toBeNull();
  });

  it("skips nights and weekends in UTC", () => {
    // Friday 16:30 UTC + 90 business minutes = Monday 10:00 UTC.
    const due = addBusinessMinutes(new Date("2026-12-04T16:30:00.000Z"), 90, schedule, "UTC");
    expect(due.toISOString()).toBe("2026-12-07T10:00:00.000Z");
  });

  it("applies the mailbox timezone, including DST offsets", () => {
    // Monday 09:30 in New York (EST) + 60 minutes = 10:30 local.
    const due = addBusinessMinutes(
      new Date("2026-12-07T14:30:00.000Z"),
      60,
      schedule,
      "America/New_York",
    );
    expect(due.toISOString()).toBe("2026-12-07T15:30:00.000Z");
  });

  it("moves a closed-day start to the next business morning", () => {
    // Saturday 10:00 UTC + 30 minutes = Monday 09:30 UTC.
    const due = addBusinessMinutes(new Date("2026-12-05T10:00:00.000Z"), 30, schedule, "UTC");
    expect(due.toISOString()).toBe("2026-12-07T09:30:00.000Z");
  });
});

describe("SLA escalation", () => {
  let workspaceId = "";
  let mailboxId = "";
  let conversationId = "";

  beforeAll(async () => {
    await getTestServer();
    const run = Date.now().toString(36);
    const workspace = await prismaUnscoped.workspace.create({
      data: { name: "Business hours", slug: `business-hours-${run}` },
    });
    workspaceId = workspace.id;
    const user = await prismaUnscoped.user.create({
      data: {
        workspaceId,
        name: "SLA Manager",
        email: `sla-${run}@example.com`,
        role: "admin",
      },
    });
    await setWorkspacePlan({ workspaceId, planId: "growth", assignedById: user.id });
    const mailbox = await prismaUnscoped.mailbox.create({
      data: {
        workspaceId,
        name: "SLA inbox",
        email: `sla-${run}@example.com`,
        fromName: "SLA",
        username: `sla-${run}@example.com`,
        passwordCiphertext: "v1.test",
        smtpHost: "smtp.example.com",
        imapHost: "imap.example.com",
        slaNextResponseMinutes: 30,
      },
    });
    mailboxId = mailbox.id;
    await prismaUnscoped.mailboxAccess.create({
      data: { workspaceId, mailboxId, userId: user.id, accessLevel: "manage" },
    });
    const contact = await prismaUnscoped.contact.create({
      data: {
        workspaceId,
        firstName: "Pat",
        lastName: "Buyer",
        email: `pat-${run}@example.com`,
        city: "",
        lifecycleStage: "Lead",
        leadStatus: "New",
        ownerId: user.id,
      },
    });
    const conversation = await prismaUnscoped.conversation.create({
      data: {
        workspaceId,
        subject: "Needs an answer",
        channel: "email",
        contactId: contact.id,
        mailboxId,
        lastMessageAt: new Date(),
      },
    });
    conversationId = conversation.id;
  });

  afterAll(() => {
    // The test database is a throwaway file removed with the server.
  });

  it("notifies once per escalation window", async () => {
    const now = new Date("2026-12-07T18:00:00.000Z");
    await prismaUnscoped.conversation.update({
      where: { id: conversationId },
      data: {
        slaDueAt: new Date(now.getTime() - 60_000),
        slaNotifiedAt: null,
        slaBreachedAt: null,
      },
    });
    await runSlaMonitor(now);
    let rows = await prismaUnscoped.notification.findMany({
      where: { mailboxId, type: "inbox_sla_breach" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toContain("SLA breached");
    expect(rows[0]?.title).not.toContain("still");

    // A second sweep inside the interval must not notify again.
    await runSlaMonitor(new Date(now.getTime() + 60_000));
    rows = await prismaUnscoped.notification.findMany({
      where: { mailboxId, type: "inbox_sla_breach" },
    });
    expect(rows).toHaveLength(1);

    // After another interval, a distinct escalation window is created.
    await prismaUnscoped.conversation.update({
      where: { id: conversationId },
      data: {
        slaDueAt: new Date(now.getTime() - 31 * 60_000),
        slaNotifiedAt: new Date(now.getTime() - 31 * 60_000),
      },
    });
    await runSlaMonitor(now);
    rows = await prismaUnscoped.notification.findMany({
      where: { mailboxId, type: "inbox_sla_breach" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows[1]?.title).toContain("still breached");
  });
});
