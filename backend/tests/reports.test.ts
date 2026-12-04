import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, type Session } from "./helpers";

type Report = {
  generatedAt: string;
  kpis: {
    closedWon: { count: number; amount: number };
    openPipeline: { count: number; amount: number };
    weightedPipeline: number;
    winRate: number;
    avgDaysToClose: number;
  };
  sales: {
    dealsWonByMonth: { key: string; label: string; amount: number; count: number }[];
    pipelineByStage: { stage: string; probability: number; count: number; amount: number; weighted: number }[];
    dealForecast: { month: string; amount: number; weighted: number; count: number }[];
  };
  service: {
    ticketsByStatus: { status?: string; name?: string; count: number }[];
    openTicketsByPriority: { priority?: string; name?: string; count: number }[];
  };
  underlying: { deals: unknown[]; tickets: unknown[] };
};

type DealRow = {
  amount: number;
  closedAt: Date | null;
  stageId: string;
  stage: { isClosedWon: boolean; isClosedLost: boolean; probability: number };
};

type TicketRow = { status: string; priority: string };

let dana: Session;
let report: Report;
let deals: DealRow[];
let tickets: TicketRow[];

beforeAll(async () => {
  await getTestServer();
  dana = await login("dana.whitfield@brightwavesolar.example");
  report = await apiJson<Report>(dana, "/api/reports?range=all");
  deals = await prismaUnscoped.deal.findMany({
    where: { deletedAt: null },
    select: {
      amount: true,
      closedAt: true,
      stageId: true,
      stage: { select: { isClosedWon: true, isClosedLost: true, probability: true } },
    },
  });
  tickets = await prismaUnscoped.ticket.findMany({
    where: { deletedAt: null },
    select: { status: true, priority: true },
  });
});

describe("reports", () => {
  it("computes closed-won and open pipeline totals from database records", () => {
    const won = deals.filter((deal) => deal.stage.isClosedWon && deal.closedAt);
    const open = deals.filter((deal) => !deal.closedAt);
    const closedAmount = won.reduce((sum, deal) => sum + deal.amount, 0);
    const openAmount = open.reduce((sum, deal) => sum + deal.amount, 0);

    expect(report.kpis.closedWon).toEqual({ count: won.length, amount: closedAmount });
    expect(report.kpis.openPipeline.amount).toBe(openAmount);
    expect(report.kpis.closedWon.amount).toBeGreaterThan(0);
    expect(report.kpis.openPipeline.amount).toBeGreaterThan(0);
  });

  it("computes the weighted pipeline from stage probabilities", () => {
    const weighted = deals
      .filter((deal) => !deal.closedAt)
      .reduce((sum, deal) => sum + Math.round((deal.amount * deal.stage.probability) / 100), 0);
    expect(report.kpis.weightedPipeline).toBe(weighted);
    const stageWeighted = report.sales.pipelineByStage.reduce((sum, stage) => sum + stage.weighted, 0);
    expect(Math.abs(stageWeighted - report.kpis.weightedPipeline)).toBeLessThanOrEqual(5);
  });

  it("reports a win rate consistent with closed deals", () => {
    const won = deals.filter((deal) => deal.stage.isClosedWon && deal.closedAt).length;
    const lost = deals.filter((deal) => deal.stage.isClosedLost && deal.closedAt).length;
    expect(report.kpis.winRate).toBe(Math.round((won / (won + lost)) * 100));
  });

  it("returns twelve won-by-month buckets that add up to closed won", () => {
    expect(report.sales.dealsWonByMonth.length).toBe(12);
    const sum = report.sales.dealsWonByMonth.reduce((total, row) => total + row.amount, 0);
    expect(Math.abs(sum - report.kpis.closedWon.amount)).toBeLessThanOrEqual(1);
    const winCount = report.sales.dealsWonByMonth.reduce((total, row) => total + row.count, 0);
    expect(winCount).toBe(report.kpis.closedWon.count);
  });

  it("reports ticket service metrics from database records", () => {
    const closedTickets = tickets.filter((ticket) => ticket.status === "Closed").length;
    const statusRows = report.service.ticketsByStatus as unknown as Record<string, unknown>[];
    const total = statusRows.reduce((sum, row) => sum + Number(row.count), 0);
    expect(total).toBe(60);
    const closedRow = statusRows.find((row) => (row.status ?? row.name) === "Closed");
    expect(Number(closedRow?.count)).toBe(closedTickets);

    const high = tickets.filter((ticket) => ticket.priority === "High" && ticket.status !== "Closed").length;
    const priorityRows = report.service.openTicketsByPriority as unknown as Record<string, unknown>[];
    const highRow = priorityRows.find((row) => (row.priority ?? row.name) === "High");
    expect(Number(highRow?.count ?? 0)).toBe(high);
  });

  it("exposes underlying data and supports report visibility settings", async () => {
    expect(report.underlying.deals.length).toBe(80);
    expect(report.underlying.tickets.length).toBe(60);

    const updated = await apiJson<{ visibility: Record<string, boolean> }>(dana, "/api/reports/visibility", {
      method: "POST",
      json: { forecast: false, activities: true },
    });
    expect(updated.visibility.forecast).toBe(false);
    const again = await apiJson<Report>(dana, "/api/reports?range=all");
    expect(again.sales.dealForecast.length).toBe(0);
    await apiJson(dana, "/api/reports/visibility", { method: "POST", json: { forecast: true, activities: true } });
  });
});
