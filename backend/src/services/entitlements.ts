import type { Context, MiddlewareHandler } from "hono";
import { HttpError, requireWorkspace } from "../lib/http";
import { prismaUnscoped } from "../lib/prisma";
import {
  enabledModules,
  isModuleId,
  moduleManifest,
  type ModuleId,
  type ModuleManifest,
} from "../lib/modules";
import {
  DEFAULT_PLAN_ID,
  isPlanId,
  planDefinition,
  type PlanDefinition,
  type PlanId,
  type PlanLimits,
} from "../lib/plans";

export type PlanSource = "default" | "manual" | "stripe";

export type WorkspacePlanAssignment = {
  planId: PlanId;
  source: PlanSource;
  assignedAt: Date | null;
  assignedById: string | null;
  notes: string | null;
};

export type WorkspaceEntitlementSummary = {
  workspaceId: string;
  plan: Pick<PlanDefinition, "id" | "name" | "description">;
  source: PlanSource;
  assignedAt: Date | null;
  assignedById: string | null;
  notes: string | null;
  modules: ModuleManifest[];
  entitlements: ModuleId[];
  limits: PlanLimits;
};

const DEFAULT_ASSIGNMENT: WorkspacePlanAssignment = {
  planId: DEFAULT_PLAN_ID,
  source: "default",
  assignedAt: null,
  assignedById: null,
  notes: null,
};

/**
 * Missing, inactive and unknown plan rows all fall back to Core. This keeps
 * existing workspaces usable after a deploy and prevents a damaged row from
 * accidentally granting a paid module.
 */
export async function getWorkspacePlanAssignment(workspaceId: string): Promise<WorkspacePlanAssignment> {
  const row = await prismaUnscoped.workspacePlan.findUnique({
    where: { workspaceId },
    select: {
      planId: true,
      status: true,
      source: true,
      assignedAt: true,
      assignedById: true,
      notes: true,
    },
  });
  if (!row || row.status !== "active" || !isPlanId(row.planId)) return { ...DEFAULT_ASSIGNMENT };
  return {
    planId: row.planId,
    source: row.source === "manual" ? "manual" : row.source === "stripe" ? "stripe" : "default",
    assignedAt: row.assignedAt,
    assignedById: row.assignedById,
    notes: row.notes,
  };
}

export async function getWorkspaceEntitlements(workspaceId: string): Promise<WorkspaceEntitlementSummary> {
  const assignment = await getWorkspacePlanAssignment(workspaceId);
  const plan = planDefinition(assignment.planId);
  return {
    workspaceId,
    plan: { id: plan.id, name: plan.name, description: plan.description },
    source: assignment.source,
    assignedAt: assignment.assignedAt,
    assignedById: assignment.assignedById,
    notes: assignment.notes,
    modules: enabledModules(plan.modules),
    entitlements: [...plan.modules],
    limits: { ...plan.limits },
  };
}

export async function setWorkspacePlan(options: {
  workspaceId: string;
  planId: PlanId;
  assignedById: string;
  notes?: string | null;
}): Promise<WorkspaceEntitlementSummary> {
  if (!isPlanId(options.planId)) throw new HttpError(400, "Choose a valid plan.");
  const now = new Date();
  await prismaUnscoped.workspacePlan.upsert({
    where: { workspaceId: options.workspaceId },
    create: {
      workspaceId: options.workspaceId,
      planId: options.planId,
      status: "active",
      source: "manual",
      notes: options.notes ?? null,
      assignedById: options.assignedById,
      assignedAt: now,
    },
    update: {
      planId: options.planId,
      status: "active",
      source: "manual",
      notes: options.notes ?? null,
      assignedById: options.assignedById,
      assignedAt: now,
      provider: null,
      providerCustomerId: null,
      providerSubscriptionId: null,
      trialEndsAt: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    },
  });
  return getWorkspaceEntitlements(options.workspaceId);
}

/** Removes a manual assignment so the workspace returns to the default plan. */
export async function clearWorkspacePlan(workspaceId: string): Promise<WorkspaceEntitlementSummary> {
  await prismaUnscoped.workspacePlan.deleteMany({ where: { workspaceId } });
  return getWorkspaceEntitlements(workspaceId);
}

export async function hasEntitlement(workspaceId: string, moduleId: ModuleId): Promise<boolean> {
  const summary = await getWorkspaceEntitlements(workspaceId);
  return summary.entitlements.includes(moduleId);
}

/** Throws 403 unless the active workspace's plan includes the module. */
export async function requireEntitlement(c: Context, moduleId: ModuleId): Promise<void> {
  if (!isModuleId(moduleId)) throw new HttpError(400, "Unknown module.");
  const { workspaceId } = await requireWorkspace(c);
  const summary = await getWorkspaceEntitlements(workspaceId);
  if (summary.entitlements.includes(moduleId)) return;
  throw new HttpError(
    403,
    `This workspace's ${summary.plan.name} plan does not include ${moduleManifest(moduleId).name}.`,
  );
}

/** Hono middleware for a module route or a route group. */
export function entitlementGuard(moduleId: ModuleId): MiddlewareHandler {
  return async (c, next) => {
    await requireEntitlement(c, moduleId);
    await next();
  };
}
