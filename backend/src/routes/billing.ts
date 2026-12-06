import { Hono } from "hono";
import { handleRouteError, HttpError, jsonError, requireWorkspace } from "../lib/http";
import { isPlanId, type PlanId } from "../lib/plans";
import { requiredString } from "../lib/validate";
import { audit } from "../services/recordWrite";
import {
  BillingError,
  applyStripeEvent,
  billingCatalog,
  createCheckoutSession,
  createInvoiceSubscription,
  createPortalSession,
  getBillingConfig,
  getBillingStatus,
  hasActiveProviderSubscription,
  providerCustomerId,
  verifyStripeSignature,
} from "../services/billing";
import { getWorkspaceEntitlements } from "../services/entitlements";
import { prismaUnscoped } from "../lib/prisma";

const billing = new Hono();

async function requireBillingManager(c: Parameters<typeof requireWorkspace>[0]) {
  const result = await requireWorkspace(c);
  if (result.user.role !== "super_admin") {
    throw new HttpError(403, "Only a Super Admin can manage billing.");
  }
  return result;
}

function sellablePlan(value: unknown): PlanId {
  const planId = requiredString(value, "Plan", 20);
  if (!isPlanId(planId) || planId === "core") {
    throw new HttpError(400, "Choose a paid plan.");
  }
  return planId;
}

function billingError(c: Parameters<typeof jsonError>[0], error: unknown) {
  if (error instanceof BillingError) return jsonError(c, error.status, error.message);
  return handleRouteError(c, error);
}

billing.get("/billing/catalog", async (c) => {
  try {
    c.header("Cache-Control", "public, max-age=60");
    return c.json(billingCatalog());
  } catch (error) {
    return handleRouteError(c, error);
  }
});

billing.get("/billing/status", async (c) => {
  try {
    const { workspaceId } = await requireBillingManager(c);
    const [status, current] = await Promise.all([
      getBillingStatus(workspaceId),
      getWorkspaceEntitlements(workspaceId),
    ]);
    c.header("Cache-Control", "private, no-store");
    return c.json({ status, current });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

billing.post("/billing/checkout", async (c) => {
  try {
    const { user, workspaceId } = await requireBillingManager(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const planId = sellablePlan(body.planId);
    if (await hasActiveProviderSubscription(workspaceId)) {
      throw new HttpError(400, "This workspace already has an active subscription. Use Manage billing.");
    }
    const customerId = await providerCustomerId(workspaceId);
    const result = await createCheckoutSession({
      workspaceId,
      planId,
      email: user.email,
      customerId,
    });
    await audit(
      user.id,
      "billing.checkout_started",
      "workspace",
      workspaceId,
      `Started checkout for the ${planId} plan`,
    );
    return c.json({ url: result.url });
  } catch (error) {
    return billingError(c, error);
  }
});

billing.post("/billing/invoice", async (c) => {
  try {
    const { user, workspaceId } = await requireBillingManager(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const planId = sellablePlan(body.planId);
    if (await hasActiveProviderSubscription(workspaceId)) {
      throw new HttpError(400, "This workspace already has an active subscription. Use Manage billing.");
    }
    const workspace = await prismaUnscoped.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { name: true },
    });
    const result = await createInvoiceSubscription({
      workspaceId,
      planId,
      email: user.email,
      workspaceName: workspace.name,
      customerId: await providerCustomerId(workspaceId),
    });
    await audit(
      user.id,
      "billing.invoice_started",
      "workspace",
      workspaceId,
      `Started invoice billing for the ${planId} plan`,
      { subscriptionId: result.subscriptionId },
    );
    return c.json({ invoiceUrl: result.invoiceUrl, status: result.status }, 201);
  } catch (error) {
    return billingError(c, error);
  }
});

billing.post("/billing/portal", async (c) => {
  try {
    const { workspaceId } = await requireBillingManager(c);
    const customerId = await providerCustomerId(workspaceId);
    if (!customerId) throw new HttpError(400, "This workspace does not have a billing account yet.");
    const url = await createPortalSession(customerId);
    return c.json({ url });
  } catch (error) {
    return billingError(c, error);
  }
});

billing.post("/billing/webhook", async (c) => {
  try {
    const config = getBillingConfig();
    if (!config.webhookSecret) {
      return jsonError(c, 503, "Billing webhooks are not configured.");
    }
    const payload = await c.req.text();
    if (!verifyStripeSignature(payload, c.req.header("stripe-signature") ?? null, config.webhookSecret)) {
      return jsonError(c, 400, "Invalid billing webhook signature.");
    }
    let event: { type?: unknown; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(payload) as typeof event;
    } catch {
      return jsonError(c, 400, "Invalid billing webhook payload.");
    }
    if (typeof event.type !== "string") return jsonError(c, 400, "Invalid billing webhook event.");
    await applyStripeEvent({
      type: event.type,
      data: event.data,
    });
    return c.json({ received: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default billing;
