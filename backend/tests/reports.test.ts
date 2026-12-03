import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, it } from "bun:test";
import { apiJson, login, readOnlyCopy, type Session } from "./helpers";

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

let dana: Session;
let db: Database;
let copy: ReturnType<typeof readOnlyCopy>;
let report: Report;

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
  report = await apiJson<Report>(dana, "/api/reports?range=all");
  copy = readOnlyCopy();
  db = new Database(copy.path, { readonly: true });
});

function number(sql: string): number {
  const row = db.query(sql).get() as { value: number | bigint | null } | null;
  return row?.value === null || row?.value === undefined ? 0 : Number(row.value);
}

describe("reports", () => {
  it("computes closed-won and open pipeline totals from database records", () => {
    const closed = number(
      `SELECT SUM(d.amount) value FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedWon = 1 AND d.deletedAt IS NULL`,
    );
    const closedCount = number(
      `SELECT COUNT(*) value FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedWon = 1 AND d.deletedAt IS NULL`,
    );
    const open = number(
      `SELECT SUM(d.amount) value FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedWon = 0 AND s.isClosedLost = 0 AND d.deletedAt IS NULL`,
    );
    expect(report.kpis.closedWon.amount).toBe(closed);
    expect(report.kpis.closedWon.count).toBe(closedCount);
    expect(report.kpis.openPipeline.amount).toBe(open);
    expect(report.kpis.closedWon.amount).toBeGreaterThan(0);
    expect(report.kpis.openPipeline.amount).toBeGreaterThan(0);
  });

  it("computes the weighted pipeline from stage probabilities", () => {
    const weighted = number(
      `SELECT ROUND(SUM(d.amount * s.probability / 100.0)) value FROM Deal d
       JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedWon = 0 AND s.isClosedLost = 0 AND d.deletedAt IS NULL`,
    );
    expect(report.kpis.weightedPipeline).toBe(weighted);
    const stageWeighted = report.sales.pipelineByStage.reduce((sum, stage) => sum + stage.weighted, 0);
    expect(Math.abs(stageWeighted - report.kpis.weightedPipeline)).toBeLessThanOrEqual(5);
  });

  it("reports a win rate consistent with closed deals", () => {
    const won = number(
      `SELECT COUNT(*) value FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedWon = 1 AND d.deletedAt IS NULL`,
    );
    const lost = number(
      `SELECT COUNT(*) value FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
       WHERE s.isClosedLost = 1 AND d.deletedAt IS NULL`,
    );
    expect(report.kpis.winRate).toBeCloseTo((won / (won + lost)) * 100, 0);
  });

  it("returns twelve won-by-month buckets that add up to closed won", () => {
    expect(report.sales.dealsWonByMonth.length).toBe(12);
    const sum = report.sales.dealsWonByMonth.reduce((total, row) => total + row.amount, 0);
    expect(Math.abs(sum - report.kpis.closedWon.amount)).toBeLessThanOrEqual(1);
    const winCount = report.sales.dealsWonByMonth.reduce((total, row) => total + row.count, 0);
    expect(winCount).toBe(report.kpis.closedWon.count);
  });

  it("reports ticket service metrics from database records", () => {
    const closedTickets = number("SELECT COUNT(*) value FROM Ticket WHERE status = 'Closed' AND deletedAt IS NULL");
    const statusRows = report.service.ticketsByStatus as unknown as Record<string, unknown>[];
    const total = statusRows.reduce((sum, row) => sum + Number(row.count), 0);
    expect(total).toBe(60);
    const closedRow = statusRows.find((row) => (row.status ?? row.name) === "Closed");
    expect(Number(closedRow?.count)).toBe(closedTickets);

    const high = number("SELECT COUNT(*) value FROM Ticket WHERE priority = 'High' AND status != 'Closed' AND deletedAt IS NULL");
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
