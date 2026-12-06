import crypto from "node:crypto";
import { moduleManifest } from "../lib/modules";
import {
  BILLING_TRIAL_DAYS,
  PLAN_CATALOG,
  PLAN_PRICING,
  isPlanId,
  type PlanId,
} from "../lib/plans";
import { prismaUnscoped } from "../lib/prisma";

export class BillingError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "BillingError";
    this.status = status;
  }
}

type BillingConfig = {
  secretKey: string;
  webhookSecret: string;
  priceIds: Partial<Record<PlanId, string>>;
  origin: string;
  apiBase: string;
  trialDays: number;
  configured: boolean;
};

type StripeCustomer = {
  id: string;
};

type StripeInvoice = {
  hosted_invoice_url?: string | null;
  invoice_pdf?: string | null;
};

type StripeSubscription = {
  id: string;
  status: string;
  customer: string | { id: string };
  trial_end?: number | null;
  current_period_end?: number | null;
  cancel_at_period_end?: boolean | null;
  metadata?: Record<string, string | undefined>;
  items?: { data?: { price?: { id?: string } }[] };
  latest_invoice?: StripeInvoice | string | null;
};

export type StripeEvent = {
  id?: string;
  type: string;
  data?: {
    object?: Record<string, unknown>;
  };
};

function normalizeOrigin(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/+$/, "");
}

function trialDays(): number {
  const parsed = Number(process.env.STRIPE_TRIAL_DAYS ?? BILLING_TRIAL_DAYS);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 90 ? parsed : BILLING_TRIAL_DAYS;
}

export function getBillingConfig(): BillingConfig {
  const priceIds: Partial<Record<PlanId, string>> = {
    growth: process.env.STRIPE_PRICE_GROWTH?.trim() || undefined,
    scale: process.env.STRIPE_PRICE_SCALE?.trim() || undefined,
  };
  const origin = normalizeOrigin(process.env.APP_ORIGIN);
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  return {
    secretKey,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "",
    priceIds,
    origin,
    apiBase: (process.env.STRIPE_API_BASE_URL?.trim() || "https://api.stripe.com").replace(/\/+$/, ""),
    trialDays: trialDays(),
    configured: Boolean(secretKey && origin && Object.values(priceIds).some(Boolean)),
  };
}

export function billingConfigured(): boolean {
  return getBillingConfig().configured;
}

/** Public pricing data. Never expose Stripe price IDs or secrets. */
export function billingCatalog() {
  const config = getBillingConfig();
  return {
    provider: "stripe" as const,
    configured: config.configured,
    webhookConfigured: Boolean(config.webhookSecret),
    trialDays: config.trialDays,
    plans: PLAN_CATALOG.map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      limits: plan.limits,
      modules: plan.modules.map((id) => moduleManifest(id).name),
      pricing: PLAN_PRICING[plan.id],
      sellable: plan.id !== "core",
      checkoutAvailable: plan.id !== "core" && Boolean(config.priceIds[plan.id]) && config.configured,
    })),
  };
}

function addFormValue(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null || value === "") return;
  if (typeof value === "object") {
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      addFormValue(params, key ? `${key}[${childKey}]` : childKey, childValue);
    }
    return;
  }
  params.append(key, String(value));
}

async function stripeRequest<T>(
  path: string,
  params: Record<string, unknown>,
  config = getBillingConfig(),
): Promise<T> {
  if (!config.secretKey) throw new BillingError("Billing is not configured.", 503);
  const form = new URLSearchParams();
  addFormValue(form, "", params);
  let response: Response;
  try {
    response = await fetch(`${config.apiBase}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new BillingError("The payment provider could not be reached. Try again.", 502);
  }
  const data = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
    [key: string]: unknown;
  };
  if (!response.ok) {
    throw new BillingError(
      typeof data.error?.message === "string" ? data.error.message : "The payment provider rejected that request.",
      502,
    );
  }
  return data as T;
}

export function checkoutSessionParams(input: {
  workspaceId: string;
  planId: PlanId;
  origin: string;
  email: string;
  customerId?: string | null;
}): Record<string, unknown> {
  const config = getBillingConfig();
  const priceId = config.priceIds[input.planId];
  if (!priceId) throw new BillingError("That plan is not available for online checkout.", 503);
  const origin = normalizeOrigin(input.origin);
  if (!origin) throw new BillingError("Billing is not configured.", 503);
  return {
    mode: "subscription",
    line_items: { 0: { price: priceId, quantity: 1 } },
    success_url: `${origin}/settings?billing=success#billing`,
    cancel_url: `${origin}/pricing?billing=cancelled`,
    client_reference_id: input.workspaceId,
    customer: input.customerId || undefined,
    customer_email: input.customerId ? undefined : input.email,
    automatic_tax: { enabled: true },
    billing_address_collection: "required",
    tax_id_collection: { enabled: true },
    allow_promotion_codes: true,
    metadata: { workspaceId: input.workspaceId, planId: input.planId },
    subscription_data: {
      trial_period_days: config.trialDays,
      trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
      metadata: { workspaceId: input.workspaceId, planId: input.planId },
    },
  };
}

export async function createCheckoutSession(input: {
  workspaceId: string;
  planId: PlanId;
  email: string;
  customerId?: string | null;
}): Promise<{ url: string; sessionId: string }> {
  const config = getBillingConfig();
  const params = checkoutSessionParams({ ...input, origin: config.origin });
  const session = await stripeRequest<{ id: string; url?: string | null }>(
    "/v1/checkout/sessions",
    params,
    config,
  );
  if (!session.url) throw new BillingError("The payment provider did not return a checkout URL.", 502);
  return { url: session.url, sessionId: session.id };
}

export async function createPortalSession(customerId: string): Promise<string> {
  const config = getBillingConfig();
  const session = await stripeRequest<{ url?: string | null }>(
    "/v1/billing_portal/sessions",
    { customer: customerId, return_url: `${config.origin}/settings?billing=portal#billing` },
    config,
  );
  if (!session.url) throw new BillingError("The payment provider did not return a billing portal URL.", 502);
  return session.url;
}

function dateFromUnix(value: number | null | undefined): Date | null {
  return typeof value === "number" && Number.isFinite(value) ? new Date(value * 1_000) : null;
}

function subscriptionStatus(value: string): "active" | "past_due" | "canceled" | "inactive" {
  if (value === "active" || value === "trialing") return "active";
  if (value === "past_due") return "past_due";
  if (value === "canceled" || value === "unpaid" || value === "incomplete_expired") return "canceled";
  return "inactive";
}

type SubscriptionState = {
  workspaceId: string;
  planId: PlanId;
  customerId: string;
  subscriptionId: string;
  status: string;
  trialEndsAt?: Date | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
};

/** Apply a provider subscription snapshot to the workspace entitlement row. */
export async function applySubscriptionState(input: SubscriptionState): Promise<void> {
  const status = subscriptionStatus(input.status);
  await prismaUnscoped.workspacePlan.upsert({
    where: { workspaceId: input.workspaceId },
    create: {
      workspaceId: input.workspaceId,
      planId: input.planId,
      status,
      source: "stripe",
      provider: "stripe",
      providerCustomerId: input.customerId,
      providerSubscriptionId: input.subscriptionId,
      trialEndsAt: input.trialEndsAt ?? null,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(input.cancelAtPeriodEnd),
      assignedAt: new Date(),
      notes: `Stripe subscription ${input.subscriptionId}`,
    },
    update: {
      planId: input.planId,
      status,
      source: "stripe",
      provider: "stripe",
      providerCustomerId: input.customerId,
      providerSubscriptionId: input.subscriptionId,
      trialEndsAt: input.trialEndsAt ?? null,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(input.cancelAtPeriodEnd),
      assignedAt: new Date(),
      notes: `Stripe subscription ${input.subscriptionId}`,
    },
  });
}

function subscriptionPlanId(
  metadata: Record<string, string | undefined> | undefined,
  fallback: PlanId | undefined,
  items?: StripeSubscription["items"],
): PlanId | undefined {
  const priceId = items?.data?.[0]?.price?.id;
  if (priceId) {
    const config = getBillingConfig();
    const fromPrice = (Object.entries(config.priceIds) as [PlanId, string | undefined][]).find(
      ([, configuredPrice]) => configuredPrice === priceId,
    )?.[0];
    if (fromPrice) return fromPrice;
  }
  return metadata?.planId && isPlanId(metadata.planId) ? metadata.planId : fallback;
}

function objectMetadata(value: unknown): Record<string, string | undefined> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      typeof item === "string" ? item : undefined,
    ]),
  );
}

/** Verified Stripe webhooks update entitlements without an operator or SQL edit. */
export async function applyStripeEvent(event: StripeEvent): Promise<void> {
  const object = event.data?.object;
  if (!object) return;

  if (event.type === "checkout.session.completed") {
    const metadata = objectMetadata(object.metadata);
    const workspaceId = metadata.workspaceId ?? (typeof object.client_reference_id === "string" ? object.client_reference_id : undefined);
    const customer = typeof object.customer === "string" ? object.customer : null;
    const subscription = typeof object.subscription === "string" ? object.subscription : null;
    const planId = metadata.planId && isPlanId(metadata.planId) ? metadata.planId : undefined;
    if (!workspaceId || !customer || !subscription || !planId) return;
    const current = await prismaUnscoped.workspacePlan.findUnique({
      where: { workspaceId },
      select: { providerSubscriptionId: true, status: true },
    });
    // A delayed completion for an older checkout must not replace a newer,
    // already-active subscription for the same workspace.
    if (current?.status === "active" && current.providerSubscriptionId && current.providerSubscriptionId !== subscription) {
      return;
    }
    await applySubscriptionState({
      workspaceId,
      planId,
      customerId: customer,
      subscriptionId: subscription,
      status: "active",
    });
    return;
  }

  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const subscription = object as unknown as StripeSubscription;
    if (!subscription.id) return;
    const metadata = objectMetadata(subscription.metadata);
    const existing = await prismaUnscoped.workspacePlan.findUnique({
      where: { providerSubscriptionId: subscription.id },
      select: { workspaceId: true, planId: true },
    });
    const workspaceId = metadata.workspaceId ?? existing?.workspaceId;
    const fallbackPlanId = existing?.planId && isPlanId(existing.planId) ? existing.planId : undefined;
    const planId = subscriptionPlanId(metadata, fallbackPlanId, subscription.items);
    if (!workspaceId || !planId) return;
    const customer =
      typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
    const current = await prismaUnscoped.workspacePlan.findUnique({
      where: { workspaceId },
      select: { providerSubscriptionId: true, status: true },
    });
    // Ignore late events from a previous subscription. Adopt a new active
    // subscription only when the workspace has no active one of its own.
    if (current?.providerSubscriptionId && current.providerSubscriptionId !== subscription.id) {
      const incomingActive =
        event.type !== "customer.subscription.deleted" &&
        (subscription.status === "active" || subscription.status === "trialing");
      if (!incomingActive || current.status === "active") return;
    }
    await applySubscriptionState({
      workspaceId,
      planId,
      customerId: customer,
      subscriptionId: subscription.id,
      status: event.type === "customer.subscription.deleted" ? "canceled" : subscription.status,
      trialEndsAt: dateFromUnix(subscription.trial_end),
      currentPeriodEnd: dateFromUnix(subscription.current_period_end),
      cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    });
  }
}

export type BillingStatus = {
  configured: boolean;
  webhookConfigured: boolean;
  trialDays: number;
  planId: string;
  source: string;
  status: string;
  provider: string | null;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canManagePortal: boolean;
};

export async function getBillingStatus(workspaceId: string): Promise<BillingStatus> {
  const config = getBillingConfig();
  const row = await prismaUnscoped.workspacePlan.findUnique({ where: { workspaceId } });
  return {
    configured: config.configured,
    webhookConfigured: Boolean(config.webhookSecret),
    trialDays: config.trialDays,
    planId: row?.planId ?? "core",
    source: row?.source ?? "default",
    status: row?.status ?? "inactive",
    provider: row?.provider ?? null,
    trialEndsAt: row?.trialEndsAt ?? null,
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
    canManagePortal: Boolean(row?.providerCustomerId),
  };
}

export async function providerCustomerId(workspaceId: string): Promise<string | null> {
  const row = await prismaUnscoped.workspacePlan.findUnique({
    where: { workspaceId },
    select: { providerCustomerId: true },
  });
  return row?.providerCustomerId ?? null;
}

export async function hasActiveProviderSubscription(workspaceId: string): Promise<boolean> {
  const row = await prismaUnscoped.workspacePlan.findUnique({
    where: { workspaceId },
    select: { providerSubscriptionId: true, status: true },
  });
  return Boolean(row?.providerSubscriptionId && row.status === "active");
}

/** Create a customer and a Stripe subscription that is collected by invoice. */
export async function createInvoiceSubscription(input: {
  workspaceId: string;
  planId: PlanId;
  email: string;
  workspaceName: string;
  customerId?: string | null;
}): Promise<{ subscriptionId: string; status: string; invoiceUrl: string | null }> {
  const config = getBillingConfig();
  const priceId = config.priceIds[input.planId];
  if (!priceId) throw new BillingError("That plan is not available for invoice billing.", 503);
  const customer = input.customerId
    ? { id: input.customerId }
    : await stripeRequest<StripeCustomer>(
        "/v1/customers",
        {
          email: input.email,
          name: input.workspaceName,
          metadata: { workspaceId: input.workspaceId },
        },
        config,
      );
  const subscription = await stripeRequest<StripeSubscription>(
    "/v1/subscriptions",
    {
      customer: customer.id,
      items: { 0: { price: priceId, quantity: 1 } },
      collection_method: "send_invoice",
      days_until_due: 30,
      automatic_tax: { enabled: true },
      metadata: { workspaceId: input.workspaceId, planId: input.planId },
      "expand[]": "latest_invoice",
    },
    config,
  );
  await applySubscriptionState({
    workspaceId: input.workspaceId,
    planId: input.planId,
    customerId: customer.id,
    subscriptionId: subscription.id,
    status: subscription.status,
    trialEndsAt: dateFromUnix(subscription.trial_end),
    currentPeriodEnd: dateFromUnix(subscription.current_period_end),
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
  });
  const invoice = subscription.latest_invoice;
  const invoiceUrl =
    invoice && typeof invoice === "object"
      ? invoice.hosted_invoice_url ?? invoice.invoice_pdf ?? null
      : null;
  return { subscriptionId: subscription.id, status: subscription.status, invoiceUrl };
}

export function verifyStripeSignature(
  payload: string,
  signatureHeader: string | null,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = signatureHeader.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(Math.floor(Date.now() / 1_000) - Number(timestamp)) > toleranceSeconds) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return signatures.some((signature) => {
    if (signature.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  });
}
