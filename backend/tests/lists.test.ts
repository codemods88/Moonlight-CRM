import { beforeAll, describe, expect, it } from "bun:test";
import { prisma, prismaUnscoped } from "../src/lib/prisma";
import { isPostgres } from "../src/lib/database";
import { apiJson, filtersParam, login, request, type Session } from "./helpers";

type Row = Record<string, unknown> & { id: string; name?: string; firstName?: string; lastName?: string };
type ListBody = { rows: Row[]; total: number; page: number; pageSize: number; sort: string; dir: string };
type SummaryBody = {
  counts: {
    all: number;
    unassigned: number;
    mine: number;
    open: number;
    closed: number;
    following: number;
    new: number;
    waitingOnUs: number;
    highPriority: number;
  };
};
type SummarySnapshotBody = SummaryBody & {
  rows: Row[];
  total: number;
  page: number;
  pageSize: number;
};

let dana: Session;

beforeAll(async () => {
  dana = await login("dana.whitfield@brightwavesolar.example");
});

describe("list API", () => {
  it("paginates contacts with a stable total", async () => {
    const first = await apiJson<ListBody>(dana, "/api/contacts?page=1&pageSize=25");
    const second = await apiJson<ListBody>(dana, "/api/contacts?page=2&pageSize=25");
    expect(first.total).toBe(400);
    expect(first.rows.length).toBe(25);
    expect(second.rows.length).toBe(25);
    expect(second.page).toBe(2);
    expect(first.rows[0].id).not.toBe(second.rows[0].id);
    const overlap = first.rows.filter((row) => second.rows.some((other) => other.id === row.id));
    expect(overlap.length).toBe(0);
  });

  it("supports 50 and 100 per page and falls back to 25 for invalid sizes", async () => {
    expect((await apiJson<ListBody>(dana, "/api/contacts?pageSize=50")).rows.length).toBe(50);
    expect((await apiJson<ListBody>(dana, "/api/contacts?pageSize=100")).rows.length).toBe(100);
    const fallback = await apiJson<ListBody>(dana, "/api/contacts?pageSize=9999");
    expect(fallback.pageSize).toBe(25);
    expect(fallback.rows.length).toBe(25);
  });

  it("sorts contacts by name in both directions with id as the tie-breaker", async () => {
    const ascending = await apiJson<ListBody>(dana, "/api/contacts?sort=name&dir=asc&pageSize=50");
    const descending = await apiJson<ListBody>(dana, "/api/contacts?sort=name&dir=desc&pageSize=50");
    const ascNames = ascending.rows.map((row) => `${String(row.lastName)} ${String(row.firstName)}`);
    const descNames = descending.rows.map((row) => `${String(row.lastName)} ${String(row.firstName)}`);
    expect([...ascNames].sort((a, b) => a.localeCompare(b))).toEqual(ascNames);
    expect([...descNames].sort((a, b) => b.localeCompare(a))).toEqual(descNames);
    expect(ascNames[0]).not.toBe(descNames[0]);
  });

  it("sorts deals by amount descending", async () => {
    const body = await apiJson<ListBody & { rows: (Row & { amount: number })[] }>(dana, "/api/deals?sort=amount&dir=desc&pageSize=50");
    const amounts = body.rows.map((row) => Number(row.amount));
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
  });

  it("searches across the indexed contact fields", async () => {
    const body = await apiJson<ListBody>(dana, "/api/contacts?q=silverado");
    expect(body.total).toBeGreaterThan(0);
    const all = JSON.stringify(body.rows).toLowerCase();
    expect(all).toContain("silverado");
  });

  it("applies owner, lifecycle and homeowner filters server-side", async () => {
    const owned = await apiJson<ListBody>(dana, `/api/contacts?pageSize=100&filters=${filtersParam([{ field: "ownerId", op: "eq", value: "seed_user_dana" }])}`);
    expect(owned.total).toBeGreaterThan(250);
    expect(owned.rows.every((row) => (row.ownerId as string) === "seed_user_dana")).toBe(true);

    const homeowners = await apiJson<ListBody>(dana, `/api/contacts?pageSize=100&filters=${filtersParam([{ field: "isHomeowner", op: "eq", value: "true" }])}`);
    expect(homeowners.total).toBe(170);

    const customers = await apiJson<ListBody>(dana, `/api/contacts?pageSize=100&filters=${filtersParam([{ field: "lifecycleStage", op: "eq", value: "Customer" }])}`);
    expect(customers.total).toBeGreaterThan(0);
    expect(customers.rows.every((row) => row.lifecycleStage === "Customer")).toBe(true);
  });

  it("filters deals by stage and tickets by status", async () => {
    const lost = await apiJson<ListBody>(dana, `/api/deals?pageSize=100&filters=${filtersParam([{ field: "stageId", op: "eq", value: "seed_stage_sales_7" }])}`);
    expect(lost.total).toBe(10);
    expect(lost.rows.every((row) => (row.stageId as string) === "seed_stage_sales_7")).toBe(true);

    const newTickets = await apiJson<ListBody>(dana, `/api/tickets?pageSize=100&filters=${filtersParam([{ field: "status", op: "eq", value: "New" }])}`);
    expect(newTickets.total).toBe(14);
    expect(newTickets.rows.every((row) => row.status === "New")).toBe(true);
  });

  it("combines a saved view with an explicit search", async () => {
    const views = await apiJson<{ views: { id: string; name: string }[] }>(dana, "/api/saved-views?objectType=contact");
    expect(views.views.length).toBeGreaterThanOrEqual(5);
    const all = views.views.find((view) => view.name === "All contacts");
    expect(all).toBeTruthy();
    const body = await apiJson<ListBody>(dana, `/api/contacts?view=${all!.id}&q=silverado&pageSize=100`);
    expect(body.total).toBeGreaterThan(0);
    expect(body.total).toBeLessThan(400);
  });

  it("counts tickets server-side beyond the list page cap", async () => {
    const user = await prismaUnscoped.user.findUniqueOrThrow({
      where: { email: "dana.whitfield@brightwavesolar.example" },
      select: { workspaceId: true },
    });
    const namePrefix = "Help Desk summary count test";
    const before = await apiJson<SummaryBody>(dana, "/api/tickets/summary");

    try {
      await prismaUnscoped.ticket.createMany({
        data: Array.from({ length: 1001 }, (_, index) => ({
          workspaceId: user.workspaceId,
          name: `${namePrefix} ${index}`,
          status: "New",
          priority: "Low",
          ownerId: dana.userId,
          source: "Form",
          category: "General inquiry",
        })),
      });

      const [summary, list] = await Promise.all([
        apiJson<SummaryBody>(dana, "/api/tickets/summary"),
        apiJson<ListBody>(dana, "/api/tickets?pageSize=1000"),
      ]);

      expect(list.rows).toHaveLength(1000);
      expect(list.total).toBe(before.counts.all + 1001);
      expect(summary.counts.all).toBe(list.total);
      expect(summary.counts.new).toBe(before.counts.new + 1001);
      expect(summary.counts.mine).toBe(before.counts.mine + 1001);
      expect(summary.counts.open).toBe(before.counts.open + 1001);
      expect(summary.counts.following).toBe(before.counts.following + 1001);
      expect(summary.counts.closed).toBe(before.counts.closed);
      expect(summary.counts.highPriority).toBe(before.counts.highPriority);
    } finally {
      await prismaUnscoped.ticket.deleteMany({
        where: { name: { startsWith: namePrefix } },
      });
    }
  });

  it("reads Help Desk counts and paged rows from one transaction snapshot", async () => {
    const originalTransaction = prisma.$transaction;
    const transactionOptions: unknown[] = [];
    const transactionCalls: string[] = [];
    (prisma as any).$transaction = (callback: (tx: any) => unknown, options: unknown) => {
      transactionOptions.push(options);
      return (originalTransaction as any).call(
        prisma,
        (tx: any) => {
          const ticket = new Proxy(tx.ticket, {
            get(target, property) {
              const value = Reflect.get(target, property);
              if (typeof value !== "function") return value;
              return (...args: unknown[]) => {
                if (property === "groupBy" || property === "findMany") {
                  transactionCalls.push(property);
                }
                return value.apply(target, args);
              };
            },
          });
          return callback(new Proxy(tx, {
            get(target, property) {
              if (property === "ticket") return ticket;
              const value = Reflect.get(target, property);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }));
        },
        options,
      );
    };

    try {
      const body = await apiJson<SummarySnapshotBody>(
        dana,
        "/api/tickets/summary?include=rows&page=1&pageSize=25",
      );
      expect(transactionOptions).toHaveLength(1);
      expect(transactionOptions[0]).toEqual({
        isolationLevel: isPostgres() ? "RepeatableRead" : "Serializable",
      });
      expect(transactionCalls).toEqual(["groupBy", "findMany"]);
      expect(body.total).toBe(body.counts.all);
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(25);
      expect(body.rows).toHaveLength(Math.min(body.pageSize, body.total));
      expect(new Set(body.rows.map((row) => row.id)).size).toBe(body.rows.length);
    } finally {
      (prisma as any).$transaction = originalTransaction;
    }
  });

  it("creates, renames, duplicates and deletes saved views persistently", async () => {
    const created = await apiJson<{ view: { id: string; name: string; filters: string; columns: string[] } }>(dana, "/api/saved-views", {
      method: "POST",
      json: {
        objectType: "contact",
        name: "Test - Sacramento homeowners",
        filters: [{ field: "isHomeowner", op: "eq", value: "true" }],
        sort: "name",
        dir: "asc",
        columns: ["name", "email", "city"],
      },
    });
    expect(created.view.id).toBeTruthy();
    expect(created.view.columns).toContain("email");

    const renamed = await apiJson<{ view: { name: string } }>(dana, `/api/saved-views/${created.view.id}`, {
      method: "PATCH",
      json: { name: "Test - Renamed view" },
    });
    expect(renamed.view.name).toBe("Test - Renamed view");

    const duplicate = await apiJson<{ view: { id: string; name: string } }>(dana, `/api/saved-views/${created.view.id}/duplicate`, {
      method: "POST",
      json: {},
    });
    expect(duplicate.view.id).not.toBe(created.view.id);

    const beforeDelete = await apiJson<{ views: { id: string }[] }>(dana, "/api/saved-views?objectType=contact");
    expect(beforeDelete.views.some((view) => view.id === created.view.id)).toBe(true);

    const deleted = await request(dana, `/api/saved-views/${created.view.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    await request(dana, `/api/saved-views/${duplicate.view.id}`, { method: "DELETE" });

    const after = await apiJson<{ views: { id: string }[] }>(dana, "/api/saved-views?objectType=contact");
    expect(after.views.some((view) => view.id === created.view.id)).toBe(false);
  });
});
