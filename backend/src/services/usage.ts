import { HttpError } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import type { PlanLimits } from "../lib/plans";
import { getWorkspaceEntitlements } from "./entitlements";

export const USAGE_METRICS = {
  "ai.tokens": { label: "AI tokens", unit: "tokens", limitKey: "aiTokensPerMonth" },
  "emails.sent": { label: "Emails sent", unit: "emails", limitKey: "emailsPerMonth" },
  "automation.runs": { label: "Automation runs", unit: "runs", limitKey: "automationRunsPerMonth" },
  "storage.mb": { label: "Storage", unit: "MB", limitKey: "storageMb" },
} as const satisfies Record<
  string,
  { label: string; unit: string; limitKey: keyof PlanLimits }
>;

export type UsageMetric = keyof typeof USAGE_METRICS;

export type UsageSummaryRow = {
  metric: UsageMetric;
  label: string;
  unit: string;
  used: number;
  limit: number;
  remaining: number;
};

/** Calendar-month periods in UTC; the same boundaries are used for every tenant. */
export function usagePeriod(now = new Date()): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

export function isUsageMetric(value: unknown): value is UsageMetric {
  return typeof value === "string" && value in USAGE_METRICS;
}

/**
 * Records metered usage before a feature enforces a limit or a future billing
 * system reads it. The upsert increments atomically, so concurrent workers do
 * not overwrite one another.
 */
export async function recordUsage(
  workspaceId: string,
  metric: UsageMetric,
  amount = 1,
  at = new Date(),
): Promise<{ metric: UsageMetric; periodStart: Date; periodEnd: Date; quantity: number }> {
  if (!isUsageMetric(metric)) throw new HttpError(400, "Unknown usage metric.");
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new HttpError(400, "Usage amount must be a positive whole number.");
  }
  const { start, end } = usagePeriod(at);
  const row = await prismaUnscoped.usageCounter.upsert({
    where: {
      workspaceId_metric_periodStart: {
        workspaceId,
        metric,
        periodStart: start,
      },
    },
    create: {
      workspaceId,
      metric,
      periodStart: start,
      periodEnd: end,
      quantity: amount,
    },
    update: { quantity: { increment: amount } },
  });
  return { metric, periodStart: row.periodStart, periodEnd: row.periodEnd, quantity: row.quantity };
}

export type UsageReservation = {
  workspaceId: string;
  counterId: string;
  metric: UsageMetric;
  amount: number;
  limit: number;
  periodStart: Date;
  periodEnd: Date;
};

/**
 * Reserves budget before a metered call. The conditional UPDATE is atomic, so
 * concurrent requests cannot both spend the last tokens in a month.
 */
export async function reserveUsage(
  workspaceId: string,
  metric: UsageMetric,
  amount: number,
  at = new Date(),
): Promise<UsageReservation> {
  if (!isUsageMetric(metric)) throw new HttpError(400, "Unknown usage metric.");
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new HttpError(400, "Usage reservation must be a positive whole number.");
  }
  const { start, end } = usagePeriod(at);
  const entitlements = await getWorkspaceEntitlements(workspaceId);
  const definition = USAGE_METRICS[metric];
  const limit = entitlements.limits[definition.limitKey];
  if (limit <= 0) {
    throw new HttpError(403, `${definition.label} is not included in this workspace's plan.`);
  }

  // Create the counter at zero first; the conditional update below is then the
  // single place that can move it, including across concurrent workers.
  const counter = await prismaUnscoped.usageCounter.upsert({
    where: { workspaceId_metric_periodStart: { workspaceId, metric, periodStart: start } },
    create: { workspaceId, metric, periodStart: start, periodEnd: end, quantity: 0 },
    update: { quantity: { increment: 0 } },
  });

  const changed = await prismaUnscoped.$executeRaw`
    UPDATE "UsageCounter"
    SET "quantity" = "quantity" + ${amount}
    WHERE "id" = ${counter.id}
      AND "quantity" + ${amount} <= ${limit}
  `;
  if (changed !== 1) {
    throw new HttpError(
      403,
      `This workspace has used its ${definition.label.toLowerCase()} budget for the month.`,
    );
  }
  return {
    workspaceId,
    counterId: counter.id,
    metric,
    amount,
    limit,
    periodStart: start,
    periodEnd: end,
  };
}

/**
 * Replaces a reservation with actual usage. A failed provider call settles to
 * zero, which returns the whole reservation to the monthly budget.
 */
export async function settleUsage(
  reservation: UsageReservation,
  actualAmount: number,
): Promise<void> {
  if (!Number.isSafeInteger(actualAmount) || actualAmount < 0) {
    throw new HttpError(400, "Settled usage must be a non-negative whole number.");
  }
  const difference = actualAmount - reservation.amount;
  if (difference === 0) return;

  if (difference > 0) {
    await prismaUnscoped.usageCounter.updateMany({
      where: { id: reservation.counterId },
      data: { quantity: { increment: difference } },
    });
    return;
  }

  const release = Math.abs(difference);
  await prismaUnscoped.$executeRaw`
    UPDATE "UsageCounter"
    SET "quantity" = CASE WHEN "quantity" >= ${release} THEN "quantity" - ${release} ELSE 0 END
    WHERE "id" = ${reservation.counterId}
  `;
}

export async function releaseUsage(reservation: UsageReservation): Promise<void> {
  await settleUsage(reservation, 0);
}

export async function getUsageSummary(workspaceId: string, now = new Date()): Promise<UsageSummaryRow[]> {
  const { start } = usagePeriod(now);
  const [entitlements, rows] = await Promise.all([
    getWorkspaceEntitlements(workspaceId),
    prismaUnscoped.usageCounter.findMany({
      where: { workspaceId, periodStart: start },
      select: { metric: true, quantity: true },
    }),
  ]);
  const used = new Map(rows.map((row) => [row.metric, row.quantity]));
  return (Object.keys(USAGE_METRICS) as UsageMetric[]).map((metric) => {
    const definition = USAGE_METRICS[metric];
    const limit = entitlements.limits[definition.limitKey];
    const quantity = used.get(metric) ?? 0;
    return {
      metric,
      label: definition.label,
      unit: definition.unit,
      used: quantity,
      limit,
      remaining: Math.max(0, limit - quantity),
    };
  });
}
