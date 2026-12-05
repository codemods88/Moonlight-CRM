import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { handleRouteError, requireUser } from "../lib/http";
import { csvResponse, toCsv } from "../lib/csv";
import { fiscalYearStart, getWorkspaceBehavior } from "../lib/workspaceBehavior";
import { audit } from "../services/recordWrite";

const reports = new Hono();

function rangeStart(range: string, fiscalYearStartMonth = 1): Date | null {
  if (range === "all") return null;
  if (range === "fiscal") return fiscalYearStart(new Date(), fiscalYearStartMonth);
  const days = Number(range) || 365;
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

function monthKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(date: Date) {
  return date.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
}

reports.get("/reports", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const range = c.req.query("range") ?? "365";
    const ownerId = c.req.query("ownerId") || undefined;
    const pipelineId = c.req.query("pipelineId") || undefined;
    const start = rangeStart(range, behavior.fiscalYearStartMonth);

    const dealWhere: Prisma.DealWhereInput = { deletedAt: null };
    if (ownerId) dealWhere.ownerId = ownerId;
    if (pipelineId) dealWhere.pipelineId = pipelineId;

    const ticketWhere: Prisma.TicketWhereInput = { deletedAt: null };
    if (ownerId) ticketWhere.ownerId = ownerId;

    const [deals, tickets, activities, pipeline, visibilityRow] = await Promise.all([
      prisma.deal.findMany({
        where: dealWhere,
        include: {
          stage: { select: { id: true, name: true, probability: true, order: true, isClosedWon: true, isClosedLost: true } },
          owner: { select: { id: true, name: true } },
          company: { select: { id: true, name: true } },
        },
        orderBy: { closeDate: "asc" },
      }),
      prisma.ticket.findMany({
        where: ticketWhere,
        select: {
          id: true,
          name: true,
          status: true,
          priority: true,
          createdAt: true,
          closedAt: true,
          owner: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.activity.findMany({
        where: {
          ownerId: ownerId ? ownerId : undefined,
          occurredAt: start ? { gte: start } : undefined,
        },
        select: { id: true, type: true, occurredAt: true, ownerId: true },
      }),
      prisma.pipeline.findFirst({
        where: pipelineId ? { id: pipelineId } : { objectType: "deal", isDefault: true },
        include: { stages: { orderBy: { order: "asc" } } },
      }),
      prisma.appSetting.findUnique({ where: { workspaceId_key: { workspaceId: user.workspaceId!, key: `report.visibility.${user.id}` } } }),
    ]);

    const visibility = visibilityRow
      ? JSON.parse(visibilityRow.value)
      : { sales: true, service: true, forecast: true };

    const inRange = (date: Date | null | undefined) =>
      Boolean(date && (!start || (date as Date).getTime() >= start.getTime()));

    const won = deals.filter((deal) => deal.stage.isClosedWon && inRange(deal.closedAt));
    const lost = deals.filter((deal) => deal.stage.isClosedLost && inRange(deal.closedAt));
    const open = deals.filter((deal) => !deal.closedAt);
    const openValue = open.reduce((sum, deal) => sum + deal.amount, 0);
    const weightedValue = open.reduce((sum, deal) => sum + Math.round((deal.amount * deal.stage.probability) / 100), 0);
    const wonValue = won.reduce((sum, deal) => sum + deal.amount, 0);
    const winRate = won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : 0;
    const avgDaysToClose = won.length
      ? Math.round(
          won.reduce((sum, deal) => sum + ((deal.closedAt as Date).getTime() - deal.createdAt.getTime()) / 86400000, 0) /
            won.length,
        )
      : 0;

    // Deals won by month (last 12 months)
    const now = new Date();
    const months: { key: string; label: string; amount: number; count: number }[] = [];
    for (let i = 11; i >= 0; i -= 1) {
      const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      months.push({ key: monthKey(date), label: monthLabel(date), amount: 0, count: 0 });
    }
    for (const deal of won) {
      if (!deal.closedAt) continue;
      const bucket = months.find((month) => month.key === monthKey(deal.closedAt as Date));
      if (bucket) {
        bucket.amount += deal.amount;
        bucket.count += 1;
      }
    }

    const stages = pipeline?.stages ?? [];
    const pipelineByStage = stages.map((stage) => {
      const stageDeals = open.filter((deal) => deal.stageId === stage.id);
      return {
        stage: stage.name,
        probability: stage.probability,
        count: stageDeals.length,
        amount: stageDeals.reduce((sum, deal) => sum + deal.amount, 0),
        weighted: stageDeals.reduce((sum, deal) => sum + Math.round((deal.amount * stage.probability) / 100), 0),
      };
    });

    const activityByRepMap = new Map<string, { name: string; total: number; email: number; call: number; meeting: number; note: number }>();
    for (const activity of activities) {
      const key = activity.ownerId ?? "unassigned";
      const entry = activityByRepMap.get(key) ?? {
        name: dealOwnerName(deals, key),
        total: 0,
        email: 0,
        call: 0,
        meeting: 0,
        note: 0,
      };
      entry.total += 1;
      if (activity.type === "email") entry.email += 1;
      else if (activity.type === "call") entry.call += 1;
      else if (activity.type === "meeting") entry.meeting += 1;
      else if (activity.type === "note") entry.note += 1;
      activityByRepMap.set(key, entry);
    }
    if (activityByRepMap.size === 0) {
      const users = await prisma.user.findMany({ select: { id: true, name: true } });
      for (const user of users) {
        activityByRepMap.set(user.id, { name: user.name, total: 0, email: 0, call: 0, meeting: 0, note: 0 });
      }
    }

    const forecastMap = new Map<string, { month: string; amount: number; weighted: number; count: number }>();
    for (const deal of open) {
      const key = monthKey(deal.closeDate);
      const entry = forecastMap.get(key) ?? {
        month: deal.closeDate.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }),
        amount: 0,
        weighted: 0,
        count: 0,
      };
      entry.amount += deal.amount;
      entry.weighted += Math.round((deal.amount * deal.stage.probability) / 100);
      entry.count += 1;
      forecastMap.set(key, entry);
    }
    const dealForecast = [...forecastMap.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, 8).map(([, value]) => value);

    const ticketStatuses = ["New", "Waiting on contact", "Waiting on us", "Closed"].map((status) => ({
      status,
      count: tickets.filter((ticket) => ticket.status === status).length,
    }));

    const weeks: { label: string; count: number }[] = [];
    const currentWeek = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const weekOffset = (currentWeek.getUTCDay() - (behavior.weekStartsOn === 1 ? 1 : 0) + 7) % 7;
    currentWeek.setUTCDate(currentWeek.getUTCDate() - weekOffset);
    for (let i = 11; i >= 0; i -= 1) {
      const startWeek = new Date(currentWeek);
      startWeek.setUTCDate(startWeek.getUTCDate() - i * 7);
      const end = new Date(startWeek);
      end.setUTCDate(end.getUTCDate() + 7);
      weeks.push({
        label: startWeek.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
        count: tickets.filter((ticket) => ticket.createdAt >= startWeek && ticket.createdAt < end).length,
      });
    }

    const openTicketsByPriority = ["High", "Medium", "Low"].map((priority) => ({
      priority,
      count: tickets.filter((ticket) => ticket.status !== "Closed" && ticket.priority === priority).length,
    }));

    return c.json({
      generatedAt: new Date().toISOString(),
      range,
      fiscalYearStartMonth: behavior.fiscalYearStartMonth,
      visibility,
      kpis: {
        closedWon: { count: won.length, amount: wonValue },
        openPipeline: { count: open.length, amount: openValue },
        weightedPipeline: weightedValue,
        winRate,
        avgDaysToClose,
      },
      sales: {
        dealsWonByMonth: months,
        pipelineByStage,
        activitiesByRep: [...activityByRepMap.values()].sort((a, b) => b.total - a.total),
        dealForecast: visibility.forecast === false ? [] : dealForecast,
      },
      service: {
        ticketsByStatus: ticketStatuses,
        ticketsCreatedOverTime: weeks,
        openTicketsByPriority,
      },
      underlying: {
        deals: deals.map((deal) => ({
          id: deal.id,
          name: deal.name,
          stage: deal.stage.name,
          amount: deal.amount,
          closeDate: deal.closeDate,
          closedAt: deal.closedAt,
          owner: deal.owner.name,
          company: deal.company?.name ?? "",
          probability: deal.stage.probability,
        })),
        tickets: tickets.map((ticket) => ({
          id: ticket.id,
          name: ticket.name,
          status: ticket.status,
          priority: ticket.priority,
          createdAt: ticket.createdAt,
          closedAt: ticket.closedAt,
          owner: ticket.owner?.name ?? "",
        })),
        activities: activities.map((activity) => ({
          id: activity.id,
          type: activity.type,
          occurredAt: activity.occurredAt,
          ownerId: activity.ownerId,
        })),
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

function dealOwnerName(deals: { ownerId: string; owner: { id: string; name: string } }[], ownerId: string): string {
  const found = deals.find((deal) => deal.ownerId === ownerId);
  return found?.owner.name ?? "Unassigned";
}

reports.get("/reports/export", async (c) => {
  try {
    const { user } = await requireUser(c);
    const behavior = await getWorkspaceBehavior(user.workspaceId);
    const range = c.req.query("range") ?? "365";
    const ownerId = c.req.query("ownerId") || undefined;
    const pipelineId = c.req.query("pipelineId") || undefined;
    const start = rangeStart(range, behavior.fiscalYearStartMonth);

    // Mirrors the rows behind the sales KPIs: deals closed inside the range plus open pipeline.
    const where: Prisma.DealWhereInput = { deletedAt: null };
    if (ownerId) where.ownerId = ownerId;
    if (pipelineId) where.pipelineId = pipelineId;
    if (start) where.OR = [{ closedAt: { gte: start } }, { closedAt: null }];

    const rows = await prisma.deal.findMany({
      where,
      include: {
        stage: { select: { name: true, probability: true, isClosedWon: true, isClosedLost: true } },
        owner: { select: { name: true } },
        company: { select: { name: true } },
        primaryContact: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ closeDate: "asc" }, { id: "asc" }],
      take: 10000,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const csv = toCsv(
      [
        { key: "name", label: "Deal name" },
        { key: "stage", label: "Stage" },
        { key: "amount", label: "Amount" },
        { key: "currency", label: "Currency" },
        { key: "probability", label: "Probability" },
        { key: "closeDate", label: "Close date" },
        { key: "closedAt", label: "Closed at" },
        { key: "owner", label: "Owner" },
        { key: "company", label: "Company" },
        { key: "contact", label: "Primary contact" },
      ],
      rows.map((row) => ({
        name: row.name,
        stage: row.stage.name,
        amount: row.amount,
        currency: behavior.currency,
        probability: row.stage.probability,
        closeDate: row.closeDate.toISOString(),
        closedAt: row.closedAt?.toISOString(),
        owner: row.owner.name,
        company: row.company?.name,
        contact: `${row.primaryContact.firstName} ${row.primaryContact.lastName}`,
      })),
    );
    await audit(user.id, "report.exported", "report", null, `Exported ${rows.length} deal report rows`, {
      format: "csv",
      range,
      ownerId: ownerId ?? null,
      pipelineId: pipelineId ?? null,
    });
    return csvResponse(csv, `moonlight-report-deals-${stamp}.csv`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

reports.post("/reports/visibility", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const visibility = {
      sales: body.sales !== false,
      service: body.service !== false,
      forecast: body.forecast !== false,
    };
    await prisma.appSetting.upsert({
      where: { workspaceId_key: { workspaceId: user.workspaceId!, key: `report.visibility.${user.id}` } },
      create: { workspaceId: user.workspaceId!, key: `report.visibility.${user.id}`, value: JSON.stringify(visibility) },
      update: { value: JSON.stringify(visibility) },
    });
    return c.json({ visibility });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default reports;
