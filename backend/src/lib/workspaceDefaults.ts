import type { Prisma } from "@prisma/client";

/**
 * Defaults for a newly created workspace. The product is UK-first, but these
 * are written explicitly at creation time rather than as database defaults so
 * upgrading the application never rewrites an existing workspace's settings.
 */
export const NEW_WORKSPACE_DEFAULTS = {
  currency: "GBP",
  timezone: "Europe/London",
  currencyDecimals: 2,
  dateFormat: "dd/MM/yyyy",
  timeFormat: "24h",
  weekStartsOn: 1,
  fiscalYearStartMonth: 4,
} as const;

export const DEFAULT_STAGES = [
  { name: "New", probability: 10, order: 1 },
  { name: "Qualified", probability: 30, order: 2 },
  { name: "Proposal", probability: 60, order: 3 },
  { name: "Negotiation", probability: 80, order: 4 },
  { name: "Closed won", probability: 100, order: 5, isClosedWon: true },
  { name: "Closed lost", probability: 0, order: 6, isClosedLost: true },
];

export async function createDefaultPipeline(
  tx: Prisma.TransactionClient,
  workspaceId: string,
): Promise<void> {
  await tx.pipeline.create({
    data: {
      workspaceId,
      name: "Sales pipeline",
      objectType: "deal",
      isDefault: true,
      stages: { create: DEFAULT_STAGES },
    },
  });
}
