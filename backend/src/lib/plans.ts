import { resolveModuleIds, type ModuleId } from "./modules";

export const PLAN_IDS = ["core", "growth", "scale"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export type PlanLimits = {
  seats: number;
  aiTokensPerMonth: number;
  emailsPerMonth: number;
  automationRunsPerMonth: number;
  storageMb: number;
};

export type PlanDefinition = {
  id: PlanId;
  name: string;
  description: string;
  modules: ModuleId[];
  limits: PlanLimits;
};

/**
 * Plans are code, not database rows. The database only records which plan a
 * workspace has been assigned, so a bad write cannot create a new entitlement.
 */
export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    id: "core",
    name: "Core",
    description: "The CRM backbone and standard mailbox access.",
    modules: resolveModuleIds(["crm.core", "mail.core"]),
    limits: {
      seats: 5,
      aiTokensPerMonth: 0,
      emailsPerMonth: 2_000,
      automationRunsPerMonth: 0,
      storageMb: 2_000,
    },
  },
  {
    id: "growth",
    name: "Growth",
    description: "Shared-inbox operations, durable automation and revenue documents for growing teams.",
    modules: resolveModuleIds(["crm.core", "mail.core", "mail.operations", "automation.workflows", "revenue"]),
    limits: {
      seats: 25,
      aiTokensPerMonth: 0,
      emailsPerMonth: 25_000,
      automationRunsPerMonth: 10_000,
      storageMb: 25_000,
    },
  },
  {
    id: "scale",
    name: "Scale",
    description: "The full customer-operations suite, including AI and enterprise controls.",
    modules: resolveModuleIds([
      "crm.core",
      "mail.core",
      "mail.operations",
      "ai.copilot",
      "automation.workflows",
      "revenue",
      "enterprise.security",
    ]),
    limits: {
      seats: 100,
      aiTokensPerMonth: 2_000_000,
      emailsPerMonth: 100_000,
      automationRunsPerMonth: 100_000,
      storageMb: 100_000,
    },
  },
];

export const DEFAULT_PLAN_ID: PlanId = "core";
export const PLAN_BY_ID = new Map<PlanId, PlanDefinition>(PLAN_CATALOG.map((plan) => [plan.id, plan]));

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

export function planDefinition(id: PlanId): PlanDefinition {
  const plan = PLAN_BY_ID.get(id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

export function planEntitlements(id: PlanId): ModuleId[] {
  return [...planDefinition(id).modules];
}
