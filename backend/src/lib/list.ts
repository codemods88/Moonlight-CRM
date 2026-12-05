import type { Context } from "hono";
import { prisma } from "./prisma";
import { pagination, query, requireUser } from "./http";

export type StoredFilter = { field: string; op: string; value: string };

export function parseStoredFilters(raw: string | null | undefined): StoredFilter[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredFilter =>
        item && typeof item.field === "string" && typeof item.op === "string" && item.value !== undefined,
    );
  } catch {
    return [];
  }
}

export type FieldHandler = (op: string, value: string) => Record<string, unknown> | null;

export function simple(field: string, cast: (value: string) => unknown = (value) => value): FieldHandler {
  return (op, value) => {
    switch (op) {
      case "eq":
        return { [field]: cast(value) };
      case "neq":
        return { NOT: { [field]: cast(value) } };
      case "in":
        return { [field]: { in: value.split(",").map((item) => cast(item.trim())) } };
      case "notIn":
        return { NOT: { [field]: { in: value.split(",").map((item) => cast(item.trim())) } } };
      case "contains":
        return { [field]: { contains: value } };
      case "gte":
        return { [field]: { gte: cast(value) } };
      case "lte":
        return { [field]: { lte: cast(value) } };
      default:
        return null;
    }
  };
}

export function buildFilterClauses(
  filters: StoredFilter[],
  handlers: Record<string, FieldHandler>,
  userId: string,
): Record<string, unknown>[] {
  const clauses: Record<string, unknown>[] = [];
  for (const filter of filters) {
    const handler = handlers[filter.field];
    if (!handler) continue;
    const value = filter.value === "$me" ? userId : filter.value;
    const clause = handler(filter.op, value);
    if (clause) clauses.push(clause);
  }
  return clauses;
}

export function dateRangeFor(op: string): { gte: Date; lt: Date } | null {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (op === "dueToday") {
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { gte: start, lt: end };
  }
  if (op === "overdue") {
    return { gte: new Date(0), lt: start };
  }
  if (op === "upcoming") {
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { gte: end, lt: new Date(now.getTime() + 365 * 86400000) };
  }
  if (op === "thisMonth") {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { gte: first, lt: next };
  }
  return null;
}

export type ListContext = {
  userId: string;
  page: number;
  pageSize: number;
  skip: number;
  take: number;
  search?: string;
  filters: StoredFilter[];
  viewId?: string;
  sort: string;
  dir: "asc" | "desc";
  viewName?: string;
};

export async function getListContext(
  c: Context,
  objectType: string,
  defaults: { sort: string; dir?: "asc" | "desc" },
): Promise<ListContext> {
  const { user } = await requireUser(c);
  const { page, pageSize, skip, take } = pagination(c);
  const viewId = query(c, "view");
  let view: { name: string; filters: string; sort: string | null; dir: string | null } | null = null;
  if (viewId) {
    view = await prisma.savedView.findUnique({
      where: { id: viewId },
      select: { name: true, filters: true, sort: true, dir: true },
    });
  }
  const filters = [
    ...(view ? parseStoredFilters(view.filters) : []),
    ...parseStoredFilters(query(c, "filters")),
  ];
  const sort = query(c, "sort") ?? view?.sort ?? defaults.sort;
  const requestedDir = query(c, "dir") ?? view?.dir ?? defaults.dir ?? "asc";
  return {
    userId: user.id,
    page,
    pageSize,
    skip,
    take,
    search: query(c, "q") ?? query(c, "search"),
    filters,
    viewId,
    sort,
    dir: requestedDir === "desc" ? "desc" : "asc",
    viewName: view?.name,
  };
}

export function orderBy(sort: string, dir: "asc" | "desc", map: Record<string, unknown>, fallback: string): unknown[] {
  const primary = map[sort] ?? map[fallback] ?? { createdAt: "desc" };
  return [primary, { id: dir === "asc" ? "asc" : "desc" }];
}

export function nameSearch(search: string | undefined, fields: string[]): Record<string, unknown>[] {
  if (!search) return [];
  const trimmed = search.trim();
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const clauses: Record<string, unknown>[] = [];
  clauses.push(...fields.map((field) => ({ [field]: { contains: trimmed } })));
  if (tokens.length > 1) {
    clauses.push({ AND: tokens.map((token) => ({ OR: fields.map((field) => ({ [field]: { contains: token } })) })) });
  }
  return [{ OR: clauses }];
}

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  const safe = typeof value !== "number" && /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

export function toCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  return [headers.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\n");
}

export function startOfToday(): Date {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return now;
}

/** Restricts a list query to explicitly selected record ids (used by bulk export). */
export function applyIdFilter<T extends Record<string, unknown>>(where: T, ids: string | undefined): T {
  const list = (ids ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  if (!list.length) return where;
  return { ...where, id: { in: list } };
}
