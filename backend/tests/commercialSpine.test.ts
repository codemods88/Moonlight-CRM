import { Hono } from "hono";
import { afterAll, describe, expect, it } from "bun:test";
import { handleRouteError, type AppEnv } from "../src/lib/http";
import { prismaUnscoped } from "../src/lib/prisma";
import { PLAN_CATALOG } from "../src/lib/plans";
import { MODULE_BY_ID } from "../src/lib/modules";
import {
  clearWorkspacePlan,
  entitlementGuard,
  getWorkspaceEntitlements,
  setWorkspacePlan,
} from "../src/services/entitlements";
import { getUsageSummary, recordUsage } from "../src/services/usage";
import { readWorkspaceSecret } from "../src/services/workspaceSecrets";
import { apiJson, login, request, type Session } from "./helpers";

const ADMIN_EMAIL = "dana.whitfield@brightwavesolar.example";
const ADMIN_EMAIL_2 = "marcus.oyelaran@brightwavesolar.example";

async function workspaceIdFor(session: Session): Promise<string> {
  const me = await apiJson<{ user: { workspaceId: string } }>(session, "/api/me");
  return me.user.workspaceId;
}

afterAll(async () => {
  const admin = await login(ADMIN_EMAIL);
  await request(admin, "/api/settings/plan", { method: "DELETE" }).catch(() => undefined);
  await request(admin, "/api/settings/secrets/OPENAI_API_KEY", { method: "DELETE" }).catch(() => undefined);
});

describe("commercial plan catalog", () => {
  it("keeps plans internally consistent and dependency-complete", () => {
    expect(PLAN_CATALOG.map((plan) => plan.id)).toEqual(["core", "growth", "scale"]);
    for (const plan of PLAN_CATALOG) {
      for (const moduleId of plan.modules) {
        const manifest = MODULE_BY_ID.get(moduleId);
        expect(manifest).toBeDefined();
        for (const dependency of manifest!.requires) {
          expect(plan.modules).toContain(dependency);
        }
      }
      expect(new Set(plan.modules).size).toBe(plan.modules.length);
    }
    expect(PLAN_CATALOG.find((plan) => plan.id === "core")!.modules).toEqual(["crm.core", "mail.core"]);
    expect(PLAN_CATALOG.find((plan) => plan.id === "growth")!.modules).toContain("mail.operations");
    expect(PLAN_CATALOG.find((plan) => plan.id === "scale")!.modules).toContain("ai.copilot");
  });
});

describe("workspace entitlements and manual overrides", () => {
  it("defaults to Core and exposes plan-gated modules", async () => {
    const admin = await login(ADMIN_EMAIL);
    await clearWorkspacePlan(await workspaceIdFor(admin));

    const response = await request(admin, "/api/entitlements");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      plan: { id: string };
      source: string;
      entitlements: string[];
      usage: { metric: string; used: number; limit: number }[];
    };
    expect(body.plan.id).toBe("core");
    expect(body.source).toBe("default");
    expect(body.entitlements).toEqual(["crm.core", "mail.core"]);
    expect(body.usage.find((row) => row.metric === "emails.sent")?.limit).toBe(2_000);
  });

  it("lets a Super Admin override the plan and reset it to Core", async () => {
    const admin = await login(ADMIN_EMAIL);
    const workspaceId = await workspaceIdFor(admin);

    const changed = await request(admin, "/api/settings/plan", {
      method: "PUT",
      json: { planId: "scale", notes: "Pilot account" },
    });
    expect(changed.status).toBe(200);
    const changedBody = (await changed.json()) as {
      current: { plan: { id: string }; source: string; entitlements: string[] };
    };
    expect(changedBody.current.plan.id).toBe("scale");
    expect(changedBody.current.source).toBe("manual");
    expect(changedBody.current.entitlements).toContain("ai.copilot");

    const persisted = await getWorkspaceEntitlements(workspaceId);
    expect(persisted.plan.id).toBe("scale");
    expect(persisted.source).toBe("manual");

    const reset = await request(admin, "/api/settings/plan", { method: "DELETE" });
    expect(reset.status).toBe(200);
    expect(((await reset.json()) as { current: { plan: { id: string } } }).current.plan.id).toBe("core");
  });

  it("rejects a non-Super-Admin administrator", async () => {
    const admin = await login(ADMIN_EMAIL_2);
    const response = await request(admin, "/api/settings/plan", {
      method: "PUT",
      json: { planId: "scale" },
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toContain("Super Admin");
  });

  it("does not let a customer assign a paid plan when billing is configured", async () => {
    const previousSecret = process.env.STRIPE_SECRET_KEY;
    const previousOrigin = process.env.APP_ORIGIN;
    const previousOperators = process.env.INSTANCE_ADMIN_EMAILS;
    const previousPrice = process.env.STRIPE_PRICE_GROWTH;
    process.env.STRIPE_SECRET_KEY = "sk_test_configured";
    process.env.APP_ORIGIN = "https://app.moonlight.example";
    process.env.STRIPE_PRICE_GROWTH = "price_growth";
    delete process.env.INSTANCE_ADMIN_EMAILS;
    try {
      const admin = await login(ADMIN_EMAIL);
      const response = await request(admin, "/api/settings/plan", {
        method: "PUT",
        json: { planId: "scale" },
      });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: string }).error).toContain("billed automatically");
      const view = await request(admin, "/api/settings/plan");
      expect(view.status).toBe(200);
      expect(((await view.json()) as { canManagePlan: boolean }).canManagePlan).toBe(false);
    } finally {
      if (previousSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = previousSecret;
      if (previousOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = previousOrigin;
      if (previousOperators === undefined) delete process.env.INSTANCE_ADMIN_EMAILS;
      else process.env.INSTANCE_ADMIN_EMAILS = previousOperators;
      if (previousPrice === undefined) delete process.env.STRIPE_PRICE_GROWTH;
      else process.env.STRIPE_PRICE_GROWTH = previousPrice;
    }
  });

  it("enforces module access at the route middleware", async () => {
    const admin = await login(ADMIN_EMAIL);
    const workspaceId = await workspaceIdFor(admin);
    await clearWorkspacePlan(workspaceId);

    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: admin.userId } });
      c.set("sessionUser", { user, sessionId: "commercial-spine-test" });
      await next();
    });
    app.get("/copilot", entitlementGuard("ai.copilot"), (c) => c.json({ ok: true }));
    app.onError((error, c) => handleRouteError(c, error));

    const denied = await app.request("/copilot");
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toContain("AI Copilot");

    await setWorkspacePlan({
      workspaceId,
      planId: "scale",
      assignedById: admin.userId,
    });
    const allowed = await app.request("/copilot");
    expect(allowed.status).toBe(200);
    await clearWorkspacePlan(workspaceId);
  });
});

describe("workspace secrets", () => {
  it("stores secrets encrypted and never returns plaintext", async () => {
    const admin = await login(ADMIN_EMAIL);
    const workspaceId = await workspaceIdFor(admin);
    const value = `sk-test-${Date.now()}-secret`;

    const stored = await request(admin, "/api/settings/secrets/OPENAI_API_KEY", {
      method: "PUT",
      json: { value, description: "AI provider key" },
    });
    expect(stored.status).toBe(200);
    const storedBody = await stored.text();
    expect(storedBody).not.toContain(value);
    expect((JSON.parse(storedBody) as { secret: { name: string } }).secret.name).toBe("OPENAI_API_KEY");

    const listed = await request(admin, "/api/settings/secrets");
    expect(listed.status).toBe(200);
    const listedBody = await listed.text();
    expect(listedBody).not.toContain(value);
    expect(listedBody).not.toContain("ciphertext");
    expect((JSON.parse(listedBody) as { secrets: { name: string }[] }).secrets[0].name).toBe("OPENAI_API_KEY");

    const row = await prismaUnscoped.workspaceSecret.findUniqueOrThrow({
      where: { workspaceId_name: { workspaceId, name: "OPENAI_API_KEY" } },
      select: { ciphertext: true },
    });
    expect(row.ciphertext).not.toContain(value);
    expect(await readWorkspaceSecret(workspaceId, "OPENAI_API_KEY")).toBe(value);

    const removed = await request(admin, "/api/settings/secrets/OPENAI_API_KEY", { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(await readWorkspaceSecret(workspaceId, "OPENAI_API_KEY")).toBeNull();
  });
});

describe("usage counters", () => {
  it("increments durable monthly usage and reports plan limits", async () => {
    const admin = await login(ADMIN_EMAIL);
    const workspaceId = await workspaceIdFor(admin);
    const before = await getUsageSummary(workspaceId);
    const beforeEmails = before.find((row) => row.metric === "emails.sent")!.used;

    await recordUsage(workspaceId, "emails.sent", 3);
    await recordUsage(workspaceId, "emails.sent", 2);

    const after = await getUsageSummary(workspaceId);
    const emails = after.find((row) => row.metric === "emails.sent")!;
    expect(emails.used).toBe(beforeEmails + 5);
    expect(emails.limit).toBe(2_000);
    expect(emails.remaining).toBe(2_000 - emails.used);
  });
});
