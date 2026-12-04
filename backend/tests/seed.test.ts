import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { getTestServer, readOnlyCopy } from "./helpers";

let db: Database;
let copy: ReturnType<typeof readOnlyCopy>;

function count(sql: string): number {
  const row = db.query(sql).get() as { c: number | bigint } | null;
  return row ? Number(row.c) : 0;
}

function asDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return new Date(value);
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

beforeAll(async () => {
  await getTestServer();
  copy = readOnlyCopy();
  db = new Database(copy.path, { readonly: true });
});

afterAll(() => {
  db?.close();
  copy?.cleanup();
});

describe("seed integrity", () => {
  it("has the exact record counts requested by the spec", () => {
    expect(count("SELECT COUNT(*) c FROM Company")).toBe(120);
    expect(count("SELECT COUNT(*) c FROM Contact")).toBe(400);
    expect(count("SELECT COUNT(*) c FROM Deal")).toBe(80);
    expect(count("SELECT COUNT(*) c FROM Ticket")).toBe(60);
    expect(count("SELECT COUNT(*) c FROM Task")).toBe(110);
    expect(count("SELECT COUNT(*) c FROM Conversation")).toBe(24);
    expect(count("SELECT COUNT(*) c FROM Sequence")).toBe(4);
    expect(count("SELECT COUNT(*) c FROM EmailTemplate")).toBe(8);
    expect(count("SELECT COUNT(*) c FROM User")).toBe(6);
    expect(count("SELECT COUNT(*) c FROM Team")).toBe(3);
    const enrollments = count("SELECT COUNT(*) c FROM Enrollment");
    expect(enrollments).toBeGreaterThanOrEqual(85);
    expect(enrollments).toBeLessThanOrEqual(95);
    expect(count("SELECT COUNT(*) c FROM Import")).toBe(1);
  });

  it("splits contacts between companies and homeowners", () => {
    expect(count("SELECT COUNT(*) c FROM Contact WHERE companyId IS NOT NULL")).toBe(230);
    expect(count("SELECT COUNT(*) c FROM Contact WHERE isHomeowner = 1")).toBe(170);
  });

  it("matches the required sales stage distribution", () => {
    const rows = db
      .query(
        `SELECT s.name AS name, COUNT(*) AS c FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
         WHERE s.pipelineId = 'seed_pipeline_sales' GROUP BY s.name`,
      )
      .all() as { name: string; c: number }[];
    const byName = new Map(rows.map((row) => [row.name, Number(row.c)]));
    expect(byName.get("Appointment scheduled")).toBe(12);
    expect(byName.get("Qualified to buy")).toBe(12);
    expect(byName.get("Presentation scheduled")).toBe(11);
    expect(byName.get("Decision maker bought-in")).toBe(9);
    expect(byName.get("Contract sent")).toBe(8);
    expect(byName.get("Closed won")).toBe(18);
    expect(byName.get("Closed lost")).toBe(10);
  });

  it("keeps won deals inside the previous twelve months", () => {
    const rows = db
      .query(
        `SELECT d.closedAt AS closedAt FROM Deal d JOIN PipelineStage s ON s.id = d.stageId
         WHERE s.isClosedWon = 1`,
      )
      .all() as { closedAt: unknown }[];
    expect(rows.length).toBe(18);
    const now = Date.now();
    const oldest = now - 366 * 86400000;
    for (const row of rows) {
      const date = asDate(row.closedAt);
      expect(date).not.toBeNull();
      expect(date!.getTime()).toBeLessThanOrEqual(now);
      expect(date!.getTime()).toBeGreaterThanOrEqual(oldest);
    }
  });

  it("matches the support pipeline distribution and ticket rules", () => {
    const rows = db
      .query("SELECT status, COUNT(*) c FROM Ticket GROUP BY status")
      .all() as { status: string; c: number }[];
    const byStatus = new Map(rows.map((row) => [row.status, Number(row.c)]));
    expect(byStatus.get("New")).toBe(14);
    expect(byStatus.get("Waiting on contact")).toBe(12);
    expect(byStatus.get("Waiting on us")).toBe(16);
    expect(byStatus.get("Closed")).toBe(18);

    expect(count("SELECT COUNT(*) c FROM Ticket WHERE primaryContactId IS NULL")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM Ticket WHERE createdAt > strftime('%s','now') * 1000")).toBe(0);

    const orphanCustomers = count(
      `SELECT COUNT(*) c FROM Ticket t JOIN Contact c ON c.id = t.primaryContactId
       WHERE c.lifecycleStage NOT IN ('Customer','Evangelist')
         AND NOT EXISTS (SELECT 1 FROM DealContact dc JOIN Deal d ON d.id = dc.dealId
                         JOIN PipelineStage s ON s.id = d.stageId
                         WHERE dc.contactId = c.id AND s.isClosedWon = 1)`,
    );
    expect(orphanCustomers).toBe(0);
  });

  it("uses reserved .example emails and 555-01XX phone numbers everywhere", () => {
    expect(count("SELECT COUNT(*) c FROM Contact WHERE email NOT LIKE '%.example'")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM User WHERE email NOT LIKE '%.example'")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM Company WHERE domain IS NOT NULL AND domain NOT LIKE '%.example'")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM Contact WHERE phone IS NOT NULL AND phone NOT LIKE '%555-01%'")).toBe(0);
  });

  it("associates every deal with a primary contact and every commercial deal with a company", () => {
    expect(count("SELECT COUNT(*) c FROM Deal WHERE primaryContactId IS NULL")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM Deal WHERE amount >= 95000 AND companyId IS NULL")).toBe(0);
  });

  it("has 35 completed tasks and the required sequence step counts", () => {
    expect(count("SELECT COUNT(*) c FROM Task WHERE status = 'completed'")).toBe(35);
    const steps = db
      .query("SELECT sequenceId, COUNT(*) c FROM SequenceStep GROUP BY sequenceId")
      .all() as { sequenceId: string; c: number }[];
    const counts = steps.map((row) => Number(row.c)).sort((a, b) => a - b);
    expect(counts).toEqual([3, 4, 5, 6]);
  });

  it("seeds the fall home show import with 42 new records", () => {
    const row = db.query("SELECT name, objectType, newRecords, updatedRecords, errors FROM Import LIMIT 1").get() as {
      name: string;
      objectType: string;
      newRecords: number;
      updatedRecords: number;
      errors: number;
    };
    expect(row.name).toContain("Fall home show leads");
    expect(row.objectType).toBe("contact");
    expect(Number(row.newRecords)).toBe(42);
    expect(Number(row.updatedRecords)).toBe(0);
    expect(Number(row.errors)).toBe(0);
  });
});
