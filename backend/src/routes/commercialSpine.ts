import { Hono } from "hono";
import { handleRouteError, HttpError, requireWorkspace } from "../lib/http";
import { MODULES } from "../lib/modules";
import { isPlanId, PLAN_CATALOG } from "../lib/plans";
import { optionalString, requiredString } from "../lib/validate";
import {
  clearWorkspacePlan,
  getWorkspaceEntitlements,
  setWorkspacePlan,
} from "../services/entitlements";
import { getUsageSummary } from "../services/usage";
import {
  deleteWorkspaceSecret,
  listWorkspaceSecrets,
  putWorkspaceSecret,
} from "../services/workspaceSecrets";
import { audit } from "../services/recordWrite";
import { billingConfigured } from "../services/billing";
import { getAiStatus, testAiConnection } from "../services/aiCopilot";

const commercialSpine = new Hono();

async function requirePlanViewer(c: Parameters<typeof requireWorkspace>[0]) {
  const result = await requireWorkspace(c);
  if (result.user.role !== "super_admin") {
    throw new HttpError(403, "Only a Super Admin can manage the workspace plan and secrets.");
  }
  return result;
}

function canManagePlan(user: { role: string; email: string }): boolean {
  if (!billingConfigured()) return true;
  if (user.role !== "super_admin") return false;
  const operators = (process.env.INSTANCE_ADMIN_EMAILS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return operators.includes(user.email.toLowerCase());
}

async function requirePlanManager(c: Parameters<typeof requireWorkspace>[0]) {
  const result = await requirePlanViewer(c);
  if (!canManagePlan(result.user)) {
    throw new HttpError(403, "This workspace is billed automatically. Use Billing to change its plan.");
  }
  return result;
}

commercialSpine.get("/entitlements", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const [current, usage] = await Promise.all([
      getWorkspaceEntitlements(workspaceId),
      getUsageSummary(workspaceId),
    ]);
    c.header("Cache-Control", "private, no-store");
    return c.json({
      workspaceId: current.workspaceId,
      plan: current.plan,
      source: current.source,
      modules: current.modules,
      entitlements: current.entitlements,
      limits: current.limits,
      usage,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.get("/settings/plan", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanViewer(c);
    const [current, usage] = await Promise.all([
      getWorkspaceEntitlements(workspaceId),
      getUsageSummary(workspaceId),
    ]);
    c.header("Cache-Control", "private, no-store");
    return c.json({
      current,
      plans: PLAN_CATALOG,
      modules: MODULES,
      usage,
      canManagePlan: canManagePlan(user),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.put("/settings/plan", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanManager(c);
    const body = await c.req.json().catch(() => ({}));
    const planId = requiredString(body.planId, "Plan", 20);
    if (!isPlanId(planId)) throw new HttpError(400, "Choose a valid plan.");
    const notes = body.notes === undefined ? null : optionalString(body.notes, "Notes", 500);
    const before = await getWorkspaceEntitlements(workspaceId);
    const current = await setWorkspacePlan({
      workspaceId,
      planId,
      assignedById: user.id,
      notes,
    });
    await audit(
      user.id,
      "workspace.plan_changed",
      "workspace",
      workspaceId,
      `Set workspace plan to ${current.plan.name}`,
      { before: before.plan.id, after: current.plan.id, notes },
    );
    return c.json({ current, plans: PLAN_CATALOG, modules: MODULES });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.delete("/settings/plan", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanManager(c);
    const before = await getWorkspaceEntitlements(workspaceId);
    const current = await clearWorkspacePlan(workspaceId);
    await audit(
      user.id,
      "workspace.plan_reset",
      "workspace",
      workspaceId,
      "Reset workspace plan to the default",
      { before: before.plan.id, after: current.plan.id },
    );
    return c.json({ current, plans: PLAN_CATALOG, modules: MODULES });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/**
 * Provider status for the Super Admin settings card. Unlike /ai/status this
 * route is not behind the Copilot entitlement, so a key can be configured and
 * checked before the plan that uses it is assigned.
 */
commercialSpine.get("/settings/ai-provider", async (c) => {
  try {
    const { workspaceId } = await requirePlanViewer(c);
    const status = await getAiStatus(workspaceId);
    c.header("Cache-Control", "private, no-store");
    return c.json(status);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.post("/settings/ai-provider/test", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanViewer(c);
    const result = await testAiConnection(workspaceId);
    await audit(
      user.id,
      "ai.provider_tested",
      "workspace",
      workspaceId,
      `Tested the AI provider from settings (${result.ok ? "ok" : "failed"})`,
      { ok: result.ok, status: result.httpStatus, host: result.host, model: result.model },
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.get("/settings/secrets", async (c) => {
  try {
    const { workspaceId } = await requirePlanViewer(c);
    const secrets = await listWorkspaceSecrets(workspaceId);
    c.header("Cache-Control", "private, no-store");
    return c.json({ secrets });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.put("/settings/secrets/:name", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanViewer(c);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.value !== "string") throw new HttpError(400, "Secret value is required.");
    const description =
      body.description === undefined ? undefined : optionalString(body.description, "Description", 200);
    const secret = await putWorkspaceSecret({
      workspaceId,
      name: c.req.param("name"),
      value: body.value,
      actorId: user.id,
      description,
    });
    await audit(
      user.id,
      "workspace.secret_set",
      "workspace",
      workspaceId,
      `Stored workspace secret ${secret.name}`,
      { name: secret.name, description: secret.description },
    );
    return c.json({ secret });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

commercialSpine.delete("/settings/secrets/:name", async (c) => {
  try {
    const { user, workspaceId } = await requirePlanViewer(c);
    const name = c.req.param("name");
    const removed = await deleteWorkspaceSecret(workspaceId, name);
    if (!removed) return c.json({ error: "That workspace secret could not be found." }, 404);
    await audit(
      user.id,
      "workspace.secret_deleted",
      "workspace",
      workspaceId,
      `Deleted workspace secret ${name}`,
      { name },
    );
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default commercialSpine;
