import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import { fiscalYearStart } from "../src/lib/workspaceBehavior";

const DANA = "dana.whitfield@brightwavesolar.example";
const MARCUS = "marcus.oyelaran@brightwavesolar.example";

let dana: Session;
let marcus: Session;
let workspaceId: string;
let contactId: string;
let pipelineId: string;
let openStageId: string;
let wonStageId: string;
let conversationId: string;

const defaults = {
  currency: "USD",
  currencyDecimals: 0,
  thousandsSeparator: ",",
  decimalSeparator: ".",
  currencyPosition: "before",
  weekStartsOn: 0,
  fiscalYearStartMonth: 1,
  notifyDealAssigned: true,
  notifyTaskDue: true,
  notifyInbox: true,
};

async function setWorkspace(values: Partial<typeof defaults>) {
  await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: values });
}

beforeAll(async () => {
  await getTestServer();
  dana = await login(DANA);
  marcus = await login(MARCUS);
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: dana.userId } });
  workspaceId = user.workspaceId!;
  const contact = await prismaUnscoped.contact.findFirstOrThrow({
    where: { workspaceId, deletedAt: null },
    select: { id: true },
  });
  contactId = contact.id;
  const pipeline = await prismaUnscoped.pipeline.findFirstOrThrow({
    where: { workspaceId, objectType: "deal", isDefault: true },
    include: { stages: { orderBy: { order: "asc" } } },
  });
  pipelineId = pipeline.id;
  openStageId = pipeline.stages[0]!.id;
  wonStageId = pipeline.stages.find((stage) => stage.isClosedWon)!.id;
  const conversation = await prismaUnscoped.conversation.findFirstOrThrow({
    where: { workspaceId },
    select: { id: true },
  });
  conversationId = conversation.id;
});

afterAll(async () => {
  await setWorkspace(defaults);
});

describe("workspace behavior settings", () => {
  it("uses workspace currency formatting in search, activities and summaries", async () => {
    await setWorkspace({ currency: "EUR", currencyDecimals: 2, thousandsSeparator: ".", decimalSeparator: "," });
    const deal = await apiJson<{ record: { id: string; name: string } }>(dana, "/api/deals", {
      method: "POST",
      json: {
        name: `Currency behavior ${Date.now()}`,
        amount: 1234,
        primaryContactId: contactId,
        pipelineId,
        stageId: openStageId,
        ownerId: marcus.userId,
      },
    });

    const record = await apiJson<{ record: { id: string }; summary: string }>(dana, `/api/deals/${deal.record.id}`);
    expect(record.summary).toContain("€1.234,00");

    const search = await apiJson<{ deals: { id: string; subtitle: string }[] }>(
      dana,
      `/api/search?q=${encodeURIComponent(deal.record.name)}`,
    );
    expect(search.deals.find((row) => row.id === deal.record.id)?.subtitle).toContain("€1.234,00");

    const activities = await apiJson<{ activities: { body: string }[] }>(dana, `/api/deals/${deal.record.id}`);
    expect(activities.activities.some((activity) => activity.body.includes("€1.234,00"))).toBe(true);

    await prismaUnscoped.deal.delete({ where: { id: deal.record.id } }).catch(() => undefined);
  });

  it("starts the fiscal range at the configured fiscal month in UTC", async () => {
    await setWorkspace({ fiscalYearStartMonth: 4 });
    const report = await apiJson<{ fiscalYearStartMonth: number; kpis: { closedWon: { count: number; amount: number } } }>(
      dana,
      "/api/reports?range=fiscal",
    );
    const expectedStart = fiscalYearStart(new Date(), 4);
    const won = await prismaUnscoped.deal.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        stage: { isClosedWon: true },
        closedAt: { gte: expectedStart },
      },
      select: { amount: true },
    });
    expect(report.fiscalYearStartMonth).toBe(4);
    expect(report.kpis.closedWon.count).toBe(won.length);
    expect(report.kpis.closedWon.amount).toBe(won.reduce((sum, deal) => sum + deal.amount, 0));
  });

  it("gates overdue task reminders on notifyTaskDue", async () => {
    await setWorkspace({ notifyTaskDue: false });
    const task = await apiJson<{ record: { id: string } }>(dana, "/api/tasks", {
      method: "POST",
      json: {
        title: `Muted overdue ${Date.now()}`,
        dueDate: new Date(Date.now() - 86_400_000).toISOString(),
        assigneeId: dana.userId,
      },
    });
    const hidden = await apiJson<{ overdueCount: number; overdueTasks: unknown[] }>(dana, "/api/notifications");
    expect(hidden.overdueCount).toBe(0);
    expect(hidden.overdueTasks).toHaveLength(0);
    expect(
      await prismaUnscoped.notification.findFirst({
        where: { userId: dana.userId, link: `/tasks?task=${task.record.id}` },
      }),
    ).toBeNull();

    await setWorkspace({ notifyTaskDue: true });
    const visible = await apiJson<{ overdueCount: number }>(dana, "/api/notifications");
    expect(visible.overdueCount).toBeGreaterThan(0);
    await apiJson(dana, `/api/tasks/${task.record.id}/complete`, { method: "PATCH", json: {} });
  });

  it("creates one deduplicated deal-assignment notification when enabled", async () => {
    await setWorkspace({ notifyDealAssigned: true });
    const created = await apiJson<{ record: { id: string } }>(dana, "/api/deals", {
      method: "POST",
      json: {
        name: `Assignment behavior ${Date.now()}`,
        amount: 500,
        primaryContactId: contactId,
        pipelineId,
        stageId: openStageId,
        ownerId: marcus.userId,
      },
    });
    const key = `deal-assigned:${created.record.id}:${marcus.userId}`;
    expect(await prismaUnscoped.notification.count({ where: { dedupeKey: key } })).toBe(1);

    await apiJson(dana, `/api/deals/${created.record.id}`, {
      method: "PATCH",
      json: { ownerId: marcus.userId },
    });
    expect(await prismaUnscoped.notification.count({ where: { dedupeKey: key } })).toBe(1);

    await setWorkspace({ notifyDealAssigned: false });
    const muted = await apiJson<{ record: { id: string } }>(dana, "/api/deals", {
      method: "POST",
      json: {
        name: `Muted assignment ${Date.now()}`,
        amount: 500,
        primaryContactId: contactId,
        pipelineId,
        stageId: openStageId,
        ownerId: marcus.userId,
      },
    });
    expect(
      await prismaUnscoped.notification.count({
        where: { dedupeKey: `deal-assigned:${muted.record.id}:${marcus.userId}` },
      }),
    ).toBe(0);
  });

  it("creates one inbox notification for a conversation assignment", async () => {
    await setWorkspace({ notifyInbox: true });
    await prismaUnscoped.conversation.update({ where: { id: conversationId }, data: { assigneeId: null } });
    await apiJson(dana, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      json: { assigneeId: marcus.userId },
    });
    const key = `conversation-assigned:${conversationId}:${marcus.userId}`;
    expect(await prismaUnscoped.notification.count({ where: { dedupeKey: key } })).toBe(1);

    await apiJson(dana, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      json: { assigneeId: marcus.userId },
    });
    expect(await prismaUnscoped.notification.count({ where: { dedupeKey: key } })).toBe(1);
  });

  it("adds the workspace currency to report exports", async () => {
    await setWorkspace({ currency: "GBP" });
    const response = await request(dana, "/api/reports/export?range=fiscal");
    expect(response.status).toBe(200);
    const csv = await response.text();
    expect(csv).toContain("Amount,Currency");
    expect(csv).toContain("GBP");
  });
});
