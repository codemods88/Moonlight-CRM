import { beforeAll, describe, expect, it } from "bun:test";
import { apiJson, filtersParam, getTestServer, login, request, type Session } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";

let dana: Session;

beforeAll(async () => {
  await getTestServer();
  dana = await login(DANA);
});

function csvLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.length > 0);
}

describe("CSV exports", () => {
  it("exports the contacts matching a filter, with CSV headers", async () => {
    const filter = filtersParam([{ field: "ownerId", op: "eq", value: dana.userId }]);
    const list = await apiJson<{ total: number }>(dana, `/api/contacts?filters=${filter}&pageSize=25`);
    const response = await request(dana, `/api/contacts/export?filters=${filter}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="moonlight-contacts-\d{4}-\d{2}-\d{2}\.csv"/,
    );

    const lines = csvLines(await response.text());
    expect(lines[0]).toBe(
      "First name,Last name,Email,Phone,Job title,Company,Owner,Lifecycle stage,Lead status,City,Created",
    );
    expect(lines.length - 1).toBe(list.total);
    expect(lines.slice(1).every((line) => line.includes("Dana Whitfield"))).toBe(true);
  });

  it("exports only explicitly selected ids for bulk export", async () => {
    const list = await apiJson<{ rows: { id: string }[] }>(dana, "/api/contacts?pageSize=25");
    const ids = list.rows.slice(0, 2).map((row) => row.id);
    const response = await request(dana, `/api/contacts/export?ids=${ids.join(",")}`);
    expect(response.status).toBe(200);
    const lines = csvLines(await response.text());
    expect(lines.length).toBe(3);
  });

  it("exports companies and tickets with readable headers", async () => {
    const companies = await request(dana, "/api/companies/export");
    expect(companies.status).toBe(200);
    expect(csvLines(await companies.text())[0]).toContain("Company name");

    const tickets = await request(dana, "/api/tickets/export");
    expect(tickets.status).toBe(200);
    expect(csvLines(await tickets.text())[0]).toContain("Ticket name");

    const deals = await request(dana, "/api/deals/export");
    expect(deals.status).toBe(200);
    expect(csvLines(await deals.text())[0]).toContain("Deal name");
  });

  it("exports the report's underlying deals for the selected owner", async () => {
    const report = await apiJson<{ underlying: { deals: unknown[] } }>(
      dana,
      `/api/reports?range=all&ownerId=${dana.userId}`,
    );
    const response = await request(dana, `/api/reports/export?range=all&ownerId=${dana.userId}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(/moonlight-report-deals-\d{4}-\d{2}-\d{2}\.csv/);
    const lines = csvLines(await response.text());
    expect(lines[0]).toContain("Deal name");
    expect(lines.length - 1).toBe(report.underlying.deals.length);
  });

  it("narrows the report export for a shorter date range", async () => {
    const all = await request(dana, "/api/reports/export?range=all");
    const recent = await request(dana, "/api/reports/export?range=30");
    const allLines = csvLines(await all.text());
    const recentLines = csvLines(await recent.text());
    expect(recent.status).toBe(200);
    expect(recentLines.length).toBeLessThanOrEqual(allLines.length);
  });

  it("rejects unauthenticated exports", async () => {
    for (const path of ["/api/contacts/export", "/api/companies/export", "/api/deals/export", "/api/tickets/export", "/api/reports/export"]) {
      const response = await request(null, path);
      expect(response.status).toBe(401);
    }
  });
});
