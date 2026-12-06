import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { checkoutSessionParams, createInvoiceSubscription } from "../src/services/billing";
import { getTestServer, login, request } from "./helpers";

const run = Date.now().toString(36);
const previous = {
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_PRICE_GROWTH: process.env.STRIPE_PRICE_GROWTH,
  STRIPE_PRICE_SCALE: process.env.STRIPE_PRICE_SCALE,
  APP_ORIGIN: process.env.APP_ORIGIN,
};
let admin: Awaited<ReturnType<typeof login>>;
let workspaceId: string;

function restoreEnv() {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function signedHeader(payload: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1_000);
  const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

beforeAll(async () => {
  await getTestServer();
  admin = await login("dana.whitfield@brightwavesolar.example");
  const workspace = await prismaUnscoped.workspace.findFirstOrThrow({
    where: { users: { some: { id: admin.userId } } },
    select: { id: true },
  });
  workspaceId = workspace.id;
});

afterEach(async () => {
  restoreEnv();
  await prismaUnscoped.workspacePlan.deleteMany({ where: { workspaceId } });
});

afterAll(async () => {
  restoreEnv();
  await prismaUnscoped.workspacePlan.deleteMany({ where: { workspaceId } });
});

describe("billing", () => {
  it("exposes the public catalog without Stripe identifiers", async () => {
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_PRICE_GROWTH;
    delete process.env.STRIPE_PRICE_SCALE;
    const response = await request(null, "/api/billing/catalog");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      configured: boolean;
      trialDays: number;
      plans: { id: string; sellable: boolean; checkoutAvailable: boolean; pricing: { monthlyMinor: number } }[];
    };
    expect(body.configured).toBe(false);
    expect(body.trialDays).toBe(14);
    expect(body.plans.find((plan) => plan.id === "growth")).toMatchObject({
      sellable: true,
      checkoutAvailable: false,
      pricing: { monthlyMinor: 4_900 },
    });
    expect(JSON.stringify(body)).not.toContain("price_");
  });

  it("builds a taxed trial checkout with workspace metadata", () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_billing";
    process.env.STRIPE_PRICE_GROWTH = "price_growth";
    process.env.APP_ORIGIN = "https://app.moonlight.example";
    const params = checkoutSessionParams({
      workspaceId: "ws_billing",
      planId: "growth",
      origin: "https://app.moonlight.example",
      email: "owner@example.com",
    });
    expect(params).toMatchObject({
      mode: "subscription",
      customer_email: "owner@example.com",
      automatic_tax: { enabled: true },
      billing_address_collection: "required",
      metadata: { workspaceId: "ws_billing", planId: "growth" },
      subscription_data: {
        trial_period_days: 14,
        metadata: { workspaceId: "ws_billing", planId: "growth" },
      },
    });
    expect(params["line_items"]).toEqual({ 0: { price: "price_growth", quantity: 1 } });
  });

  it("creates a send-invoice subscription and activates the plan", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_billing";
    process.env.STRIPE_PRICE_GROWTH = "price_growth";
    const calls: { url: string; body: URLSearchParams }[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, body: new URLSearchParams(String(init?.body ?? "")) });
      if (url.endsWith("/v1/customers")) return Response.json({ id: "cus_invoice" });
      if (url.endsWith("/v1/subscriptions")) {
        return Response.json({
          id: "sub_invoice",
          status: "active",
          customer: "cus_invoice",
          current_period_end: Math.floor(Date.now() / 1_000) + 30 * 86_400,
          latest_invoice: { hosted_invoice_url: "https://invoice.example/sub_invoice" },
        });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    try {
      const result = await createInvoiceSubscription({
        workspaceId,
        planId: "growth",
        email: "owner@example.com",
        workspaceName: "Brightwave Solar",
      });
      expect(result.invoiceUrl).toBe("https://invoice.example/sub_invoice");
      const subscription = calls.find((call) => call.url.endsWith("/v1/subscriptions"));
      expect(subscription?.body.get("collection_method")).toBe("send_invoice");
      expect(subscription?.body.get("days_until_due")).toBe("30");
      expect(subscription?.body.get("automatic_tax[enabled]")).toBe("true");
      expect(subscription?.body.get("metadata[workspaceId]")).toBe(workspaceId);
      expect(subscription?.body.get("metadata[planId]")).toBe("growth");
      const stored = await prismaUnscoped.workspacePlan.findUniqueOrThrow({ where: { workspaceId } });
      expect(stored).toMatchObject({
        planId: "growth",
        source: "stripe",
        status: "active",
        providerSubscriptionId: "sub_invoice",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not start checkout without a provider configuration", async () => {
    const response = await request(admin, "/api/billing/checkout", {
      method: "POST",
      json: { planId: "growth" },
    });
    expect(response.status).toBe(503);
  });

  it("applies signed subscription events and removes paid access on cancellation", async () => {
    const secret = `whsec_${run}`;
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    const { url } = await getTestServer();
    const subscriptionId = `sub_${run}`;

    const update = JSON.stringify({
      type: "customer.subscription.updated",
      data: {
        object: {
          id: subscriptionId,
          customer: "cus_billing",
          status: "trialing",
          trial_end: Math.floor(Date.now() / 1_000) + 86_400,
          current_period_end: Math.floor(Date.now() / 1_000) + 30 * 86_400,
          cancel_at_period_end: false,
          metadata: { workspaceId, planId: "growth" },
        },
      },
    });
    const accepted = await fetch(`${url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signedHeader(update, secret) },
      body: update,
    });
    expect(accepted.status).toBe(200);

    const stored = await prismaUnscoped.workspacePlan.findUniqueOrThrow({ where: { workspaceId } });
    expect(stored).toMatchObject({
      planId: "growth",
      status: "active",
      source: "stripe",
      provider: "stripe",
      providerCustomerId: "cus_billing",
      providerSubscriptionId: subscriptionId,
    });
    expect(stored.trialEndsAt).not.toBeNull();
    const entitlements = await request(admin, "/api/me");
    expect(((await entitlements.json()) as { entitlements: string[] }).entitlements).toContain("revenue");

    const tampered = await fetch(`${url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": "t=1,v1=bad" },
      body: update,
    });
    expect(tampered.status).toBe(400);

    const deleted = JSON.stringify({
      type: "customer.subscription.deleted",
      data: { object: { id: subscriptionId, customer: "cus_billing", status: "canceled", metadata: { workspaceId, planId: "growth" } } },
    });
    const removed = await fetch(`${url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signedHeader(deleted, secret) },
      body: deleted,
    });
    expect(removed.status).toBe(200);
    expect((await prismaUnscoped.workspacePlan.findUniqueOrThrow({ where: { workspaceId } })).status).toBe(
      "canceled",
    );
    const downgraded = await request(admin, "/api/me");
    expect(((await downgraded.json()) as { entitlements: string[] }).entitlements).not.toContain("revenue");
  });

  it("derives the plan from the current subscription price", async () => {
    const secret = `whsec_price_${run}`;
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    process.env.STRIPE_PRICE_GROWTH = "price_growth";
    process.env.STRIPE_PRICE_SCALE = "price_scale";
    const subscriptionId = `sub_price_${run}`;
    const payload = JSON.stringify({
      type: "customer.subscription.updated",
      data: {
        object: {
          id: subscriptionId,
          customer: "cus_price",
          status: "active",
          metadata: { workspaceId, planId: "growth" },
          items: { data: [{ price: { id: "price_scale" } }] },
        },
      },
    });
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signedHeader(payload, secret) },
      body: payload,
    });
    expect(response.status).toBe(200);
    const stored = await prismaUnscoped.workspacePlan.findUniqueOrThrow({ where: { workspaceId } });
    expect(stored).toMatchObject({ planId: "scale", status: "active", providerSubscriptionId: subscriptionId });
  });

  it("ignores late events from a replaced subscription", async () => {
    const secret = `whsec_replaced_${run}`;
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    const currentId = `sub_current_${run}`;
    await prismaUnscoped.workspacePlan.create({
      data: {
        workspaceId,
        planId: "scale",
        status: "active",
        source: "stripe",
        provider: "stripe",
        providerCustomerId: "cus_current",
        providerSubscriptionId: currentId,
      },
    });
    const stale = JSON.stringify({
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: `sub_old_${run}`,
          customer: "cus_old",
          status: "canceled",
          metadata: { workspaceId, planId: "growth" },
        },
      },
    });
    const { url } = await getTestServer();
    const response = await fetch(`${url}/api/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "stripe-signature": signedHeader(stale, secret) },
      body: stale,
    });
    expect(response.status).toBe(200);
    const stored = await prismaUnscoped.workspacePlan.findUniqueOrThrow({ where: { workspaceId } });
    expect(stored).toMatchObject({ planId: "scale", status: "active", providerSubscriptionId: currentId });
  });
});
