import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { clearWorkspacePlan, setWorkspacePlan } from "../src/services/entitlements";
import { getUsageSummary, reserveUsage, usagePeriod } from "../src/services/usage";
import {
  AiProviderError,
  runAiChat,
  setAiProviderForTests,
  type AiChat,
  type AiChatRequest,
} from "../src/services/aiProvider";
import { testAiConnection } from "../src/services/aiCopilot";
import { apiJson, login, request, type Session } from "./helpers";

const ADMIN_EMAIL = "dana.whitfield@brightwavesolar.example";
const SECRET = `sk-ai-test-${Date.now()}`;

let admin: Session;
let workspaceId: string;
let contactId: string;
let companyId: string;
let providerRequests: AiChatRequest[];
let provider: AiChat;

type ConnectionTest = {
  ok: boolean;
  httpStatus: number | null;
  host: string;
  model: string;
  error: string | null;
};

async function setPlan(): Promise<void> {
  await setWorkspacePlan({ workspaceId, planId: "scale", assignedById: admin.userId });
}

async function aiTokensUsed(): Promise<number> {
  const usage = await getUsageSummary(workspaceId);
  return usage.find((row) => row.metric === "ai.tokens")!.used;
}

async function taskCount(title: string): Promise<number> {
  return prismaUnscoped.task.count({ where: { workspaceId, title } });
}

function defaultProvider(): AiChat {
  return async () => {
    throw new Error("Test provider was not configured for this call.");
  };
}

/** Clears only the AI route buckets, so other rate limits in a shared test DB stay put. */
async function clearAiRateLimitBuckets(): Promise<void> {
  await prismaUnscoped.rateLimitBucket.deleteMany({
    where: { OR: [{ key: { startsWith: "ai-copilot:" } }, { key: { startsWith: "ai.test:" } }] },
  });
}

function installTestProvider(): void {
  setAiProviderForTests((requestBody) => {
    providerRequests.push(requestBody);
    return provider(requestBody);
  });
}

beforeAll(async () => {
  admin = await login(ADMIN_EMAIL);
  const me = await apiJson<{ user: { workspaceId: string } }>(admin, "/api/me");
  workspaceId = me.user.workspaceId;
  await setPlan();

  const stored = await request(admin, "/api/settings/secrets/AI_API_KEY", {
    method: "PUT",
    json: { value: SECRET, description: "AI provider key" },
  });
  expect(stored.status).toBe(200);

  const contact = await prismaUnscoped.contact.findFirstOrThrow({
    where: { workspaceId, deletedAt: null },
    select: { id: true, companyId: true, firstName: true, lastName: true },
  });
  contactId = contact.id;
  companyId =
    contact.companyId ??
    (
      await prismaUnscoped.company.findFirstOrThrow({
        where: { workspaceId, deletedAt: null },
        select: { id: true },
      })
    ).id;

  process.env.AI_MODEL = "test-model";
  process.env.AI_BASE_URL = "https://ai.example.test/v1";
  providerRequests = [];
  provider = defaultProvider();
  installTestProvider();
});

afterEach(() => {
  provider = defaultProvider();
  installTestProvider();
});

afterAll(async () => {
  setAiProviderForTests(null);
  await request(admin, "/api/settings/secrets/AI_API_KEY", { method: "DELETE" }).catch(() => undefined);
  await request(admin, "/api/settings/secrets/OPENAI_API_KEY", { method: "DELETE" }).catch(() => undefined);
  await clearWorkspacePlan(workspaceId);
  delete process.env.AI_MODEL;
  delete process.env.AI_BASE_URL;
});

describe("AI Copilot entitlement and configuration", () => {
  it("denies the module unless the plan includes ai.copilot", async () => {
    await clearWorkspacePlan(workspaceId);
    const denied = await request(admin, "/api/ai/status");
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toContain("AI Copilot");
    await setPlan();
  });

  it("keeps the provider settings card usable without the Copilot entitlement", async () => {
    await clearWorkspacePlan(workspaceId);
    try {
      const status = await apiJson<{
        provider: { configured: boolean; host: string; keySource: string; fingerprint: string | null };
        budget: { limit: number };
      }>(admin, "/api/settings/ai-provider");
      expect(status.provider.configured).toBe(true);
      expect(status.provider.host).toBe("ai.example.test");
      expect(status.provider.keySource).toBe("workspace");
      expect(status.provider.fingerprint).toBe(`…${SECRET.slice(-4)}`);
      expect(JSON.stringify(status)).not.toContain(SECRET);

      provider = async () => ({
        status: 200,
        content: '{"ok":true}',
        model: "test-model",
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
      });
      const result = await apiJson<ConnectionTest>(admin, "/api/settings/ai-provider/test", { method: "POST" });
      expect(result).toEqual({
        ok: true,
        httpStatus: 200,
        host: "ai.example.test",
        model: "test-model",
        error: null,
      });
      const audited = await prismaUnscoped.auditLog.findFirst({
        where: { workspaceId, action: "ai.provider_tested" },
        orderBy: { createdAt: "desc" },
      });
      expect(audited?.summary).toContain("Tested the AI provider from settings (ok)");
    } finally {
      await setPlan();
    }
  });

  it("refuses regular admins and members the provider settings and checks", async () => {
    const regularAdmin = await login("marcus.oyelaran@brightwavesolar.example");
    const member = await login("priya.raman@brightwavesolar.example");
    expect(regularAdmin.role).toBe("admin");
    expect(member.role).toBe("member");

    const providerCallsBefore = providerRequests.length;
    for (const session of [regularAdmin, member]) {
      const status = await request(session, "/api/settings/ai-provider");
      expect(status.status).toBe(403);

      // Neither role may spend a check or rotate the key.
      const tested = await request(session, "/api/settings/ai-provider/test", { method: "POST" });
      expect(tested.status).toBe(403);
      const rotated = await request(session, "/api/settings/secrets/AI_API_KEY", {
        method: "PUT",
        json: { value: "sk-denied-rotation" },
      });
      expect(rotated.status).toBe(403);
    }
    expect(providerRequests).toHaveLength(providerCallsBefore);

    // The Super Admin key is untouched by the refused requests.
    const unchanged = await apiJson<{ provider: { fingerprint: string | null } }>(admin, "/api/settings/ai-provider");
    expect(unchanged.provider.fingerprint).toBe(`…${SECRET.slice(-4)}`);
  });

  it("reports the configured provider and monthly token budget", async () => {
    const status = await apiJson<{
      plan: { id: string };
      provider: {
        configured: boolean;
        model: string;
        host: string;
        keySource: string;
        fingerprint: string | null;
        lastCheck: unknown;
        lastFailure: unknown;
      };
      budget: { used: number; limit: number; remaining: number };
      pendingProposals: number;
    }>(admin, "/api/ai/status");
    expect(status.plan.id).toBe("scale");
    expect(status.provider.configured).toBe(true);
    expect(status.provider.model).toBe("test-model");
    expect(status.provider.host).toBe("ai.example.test");
    expect(status.provider.keySource).toBe("workspace");
    expect(status.provider.fingerprint).toBe(`…${SECRET.slice(-4)}`);
    expect(JSON.stringify(status)).not.toContain(SECRET);
    expect(status.budget.limit).toBe(2_000_000);
    expect(status.budget.remaining).toBe(2_000_000 - status.budget.used);
    expect(status.pendingProposals).toBe(0);
  });

  it("tests the resolved provider with a minimal request", async () => {
    provider = async () => ({
      status: 200,
      content: '{"ok":true}',
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
    const result = await apiJson<ConnectionTest>(admin, "/api/ai/test", { method: "POST" });
    expect(result).toEqual({
      ok: true,
      httpStatus: 200,
      host: "ai.example.test",
      model: "test-model",
      error: null,
    });
    expect(providerRequests.at(-1)).toMatchObject({
      baseUrl: "https://ai.example.test/v1",
      model: "test-model",
      maxOutputTokens: 16,
    });
    expect(providerRequests.at(-1)?.user).toContain('{"ok":true}');

    const refreshed = await apiJson<{
      provider: { lastCheck: { ok: boolean; status: number | null; host: string; model: string } | null };
    }>(admin, "/api/ai/status");
    expect(refreshed.provider.lastCheck).toMatchObject({
      ok: true,
      status: 200,
      host: "ai.example.test",
      model: "test-model",
    });
    const audited = await prismaUnscoped.auditLog.findFirst({
      where: { workspaceId, action: "ai.provider_tested" },
      orderBy: { createdAt: "desc" },
    });
    expect(audited?.summary).toContain("Tested the AI provider (ok)");
  });

  it("fails when the provider answers with text instead of JSON", async () => {
    provider = async () => ({
      status: 200,
      content: "ok, I can hear you.",
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
    const result = await apiJson<ConnectionTest>(admin, "/api/ai/test", { method: "POST" });
    expect(result).toMatchObject({ ok: false, httpStatus: 200, host: "ai.example.test" });
    expect(result.error).toContain("did not return the expected JSON reply");
  });

  it("reports an unexpected 2xx instead of calling it healthy", async () => {
    provider = async () => ({
      status: 201,
      content: "ok",
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
    const result = await apiJson<ConnectionTest>(admin, "/api/ai/test", { method: "POST" });
    expect(result).toMatchObject({ ok: false, httpStatus: 201, host: "ai.example.test" });
    expect(result.error).toContain("HTTP 201");
  });

  it("reports a rejected key without exposing the provider body", async () => {
    provider = async () => {
      throw new AiProviderError(
        "The AI provider rejected the API key (401). Check the key source and endpoint host on the AI Copilot page.",
        401,
      );
    };
    const result = await apiJson<ConnectionTest>(admin, "/api/ai/test", { method: "POST" });
    expect(result).toMatchObject({ ok: false, httpStatus: 401, host: "ai.example.test" });
    expect(result.error).toContain("rejected the API key");

    const status = await apiJson<{
      provider: { lastFailure: { status: number | null; host: string; error: string } | null };
    }>(admin, "/api/settings/ai-provider");
    expect(status.provider.lastFailure).toMatchObject({ status: 401, host: "ai.example.test" });
    expect(status.provider.lastFailure?.error).toContain("rejected the API key");
  });

  it("names AI_MODEL when the provider's model list does not offer it", async () => {
    provider = async () => {
      throw new AiProviderError(
        "The AI model or endpoint was not found (404). Check AI_MODEL and AI_BASE_URL.",
        404,
      );
    };
    const originalFetch = globalThis.fetch;
    const calls: { url: string; authorization: string | null }[] = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      calls.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return new Response(JSON.stringify({ data: [{ id: "other-model" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const result = await testAiConnection(workspaceId);
      expect(result).toMatchObject({ ok: false, httpStatus: 404, host: "ai.example.test" });
      expect(result.error).toContain("model list does not include test-model");
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("https://ai.example.test/v1/models");
      expect(JSON.stringify(result)).not.toContain(SECRET);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rate-limits the AI routes after 30 requests a minute", async () => {
    await clearAiRateLimitBuckets();
    provider = async () => ({
      status: 200,
      content: '{"ok":true}',
      model: "test-model",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
    });
    try {
      for (let index = 0; index < 30; index += 1) {
        const response = await request(admin, "/api/ai/test", { method: "POST" });
        expect(response.status).toBe(200);
      }
      const limited = await request(admin, "/api/ai/test", { method: "POST" });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
      expect(((await limited.json()) as { code: string }).code).toBe("RATE_LIMITED");
    } finally {
      await clearAiRateLimitBuckets();
    }
  });

  it("lets only a Super Admin run the connection test", async () => {
    const member = await login("priya.raman@brightwavesolar.example");
    const response = await request(member, "/api/ai/test", { method: "POST" });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toContain("Super Admin");
  });

  it("refuses AI calls until a workspace key is configured", async () => {
    await request(admin, "/api/settings/secrets/AI_API_KEY", { method: "DELETE" });
    const status = await apiJson<{ provider: { configured: boolean } }>(admin, "/api/ai/status");
    expect(status.provider.configured).toBe(false);

    const connectionTest = await request(admin, "/api/ai/test", { method: "POST" });
    expect(connectionTest.status).toBe(409);

    const response = await request(admin, "/api/ai/summarize", {
      method: "POST",
      json: { entityType: "contact", entityId: contactId },
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("AI_API_KEY");

    const restored = await request(admin, "/api/settings/secrets/AI_API_KEY", {
      method: "PUT",
      json: { value: SECRET, description: "AI provider key" },
    });
    expect(restored.status).toBe(200);
  });
});

describe("AI Copilot read-only assistance", () => {
  it("summarizes a visible record and settles the actual token usage", async () => {
    const before = await aiTokensUsed();
    providerRequests = [];
    provider = async () => ({
      status: 200,
      content: "- Customer is evaluating a solar proposal.\n- Next: confirm the site survey.",
      model: "test-model",
      promptTokens: 120,
      completionTokens: 30,
      totalTokens: 150,
    });

    const response = await request(admin, "/api/ai/summarize", {
      method: "POST",
      json: { entityType: "contact", entityId: contactId },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      summary: string;
      model: string;
      usage: { totalTokens: number };
    };
    expect(body.summary).toContain("site survey");
    expect(body.model).toBe("test-model");
    expect(body.usage.totalTokens).toBe(150);
    expect(await aiTokensUsed()).toBe(before + 150);

    expect(providerRequests).toHaveLength(1);
    const providerRequest = providerRequests[0];
    expect(providerRequest.apiKey).toBe(SECRET);
    expect(providerRequest.baseUrl).toBe("https://ai.example.test/v1");
    expect(providerRequest.model).toBe("test-model");
    expect(providerRequest.user).toContain("contact");
    expect(providerRequest.system).toContain("Moonlight Copilot");
  });

  it("drafts without writing a CRM record", async () => {
    const beforeTasks = await prismaUnscoped.task.count({ where: { workspaceId } });
    provider = async () => ({
      status: 200,
      content: "Hi there,\n\nThanks for your time. Would next Tuesday work for the survey?",
      model: "test-model",
      promptTokens: 80,
      completionTokens: 40,
      totalTokens: 120,
    });
    const response = await request(admin, "/api/ai/draft", {
      method: "POST",
      json: {
        kind: "email",
        instructions: "Follow up about the site survey.",
        entityType: "contact",
        entityId: contactId,
      },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { draft: string };
    expect(body.draft).toContain("next Tuesday");
    expect(await prismaUnscoped.task.count({ where: { workspaceId } })).toBe(beforeTasks);
  });
});

describe("AI Copilot confirmation gates", () => {
  it("stores a task proposal and only creates the task after confirmation", async () => {
    const title = `Copilot follow-up ${Date.now()}`;
    const dueDateInput = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    provider = async () => ({
      status: 200,
      content: JSON.stringify({
        title,
        dueDate: dueDateInput,
        dueTime: "10:30",
        type: "Call",
        priority: "High",
        notes: "Confirm the survey window before calling.",
        rationale: "The customer asked for a call.",
      }),
      model: "test-model",
      promptTokens: 90,
      completionTokens: 50,
      totalTokens: 140,
    });

    const created = await request(admin, "/api/ai/proposals/task", {
      method: "POST",
      json: {
        instructions: "Create a follow-up call for this contact.",
        contactId,
        companyId,
      },
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      requiresConfirmation: boolean;
      proposal: {
        id: string;
        status: string;
        payload: {
          title: string;
          dueDate: string;
          dueTime: string;
          type: string;
          priority: string;
          assigneeId: string;
          contactId: string;
          companyId: string;
          context?: { assigneeName: string | null; contactName: string | null };
        };
      };
    };
    expect(createdBody.requiresConfirmation).toBe(true);
    expect(createdBody.proposal.status).toBe("pending");
    expect(createdBody.proposal.payload.title).toBe(title);
    expect(createdBody.proposal.payload.dueTime).toBe("10:30");
    const workspace = await prismaUnscoped.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { timezone: true },
    });
    const dueInWorkspace = new Intl.DateTimeFormat("en-CA", {
      timeZone: workspace.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(createdBody.proposal.payload.dueDate));
    expect(dueInWorkspace).toBe(dueDateInput);
    expect(createdBody.proposal.payload.type).toBe("Call");
    expect(createdBody.proposal.payload.assigneeId).toBe(admin.userId);
    expect(createdBody.proposal.payload.contactId).toBe(contactId);
    expect(createdBody.proposal.payload.companyId).toBe(companyId);
    expect(createdBody.proposal.payload.context?.assigneeName).toBe(admin.name);
    expect(await taskCount(title)).toBe(0);

    const pending = await apiJson<{ proposals: { id: string }[] }>(admin, "/api/ai/proposals");
    expect(pending.proposals.some((proposal) => proposal.id === createdBody.proposal.id)).toBe(true);

    const confirmed = await request(
      admin,
      `/api/ai/proposals/${createdBody.proposal.id}/confirm`,
      { method: "POST" },
    );
    expect(confirmed.status).toBe(200);
    const confirmedBody = (await confirmed.json()) as {
      proposal: { status: string; resultId: string };
      task: { id: string; title: string };
    };
    expect(confirmedBody.proposal.status).toBe("confirmed");
    expect(confirmedBody.proposal.resultId).toBe(confirmedBody.task.id);
    expect(confirmedBody.task.title).toBe(title);
    expect(await taskCount(title)).toBe(1);

    const remaining = await apiJson<{ proposals: { id: string }[] }>(admin, "/api/ai/proposals");
    expect(remaining.proposals.some((proposal) => proposal.id === createdBody.proposal.id)).toBe(false);
    const confirmedList = await apiJson<{ proposals: { id: string; status: string }[] }>(
      admin,
      "/api/ai/proposals?status=confirmed",
    );
    expect(
      confirmedList.proposals.find((proposal) => proposal.id === createdBody.proposal.id)?.status,
    ).toBe("confirmed");

    const again = await request(
      admin,
      `/api/ai/proposals/${createdBody.proposal.id}/confirm`,
      { method: "POST" },
    );
    expect(again.status).toBe(409);
    expect(await taskCount(title)).toBe(1);
  });

  it("rejects a pending proposal without creating a task", async () => {
    const title = `Rejected Copilot task ${Date.now()}`;
    provider = async () => ({
      status: 200,
      content: JSON.stringify({
        title,
        dueDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        dueTime: "09:00",
        type: "To-do",
        priority: "Medium",
        notes: null,
      }),
      model: "test-model",
      promptTokens: 60,
      completionTokens: 30,
      totalTokens: 90,
    });
    const created = await apiJson<{ proposal: { id: string } }>(admin, "/api/ai/proposals/task", {
      method: "POST",
      json: { instructions: "Create a low-urgency reminder.", contactId },
    });
    const rejected = await request(admin, `/api/ai/proposals/${created.proposal.id}/reject`, {
      method: "POST",
    });
    expect(rejected.status).toBe(200);
    expect(((await rejected.json()) as { proposal: { status: string } }).proposal.status).toBe(
      "rejected",
    );
    expect(await taskCount(title)).toBe(0);
  });

  it("refuses to confirm an expired proposal", async () => {
    const title = `Expired Copilot task ${Date.now()}`;
    provider = async () => ({
      status: 200,
      content: JSON.stringify({
        title,
        dueDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        dueTime: "09:00",
        type: "To-do",
        priority: "Low",
        notes: null,
      }),
      model: "test-model",
      promptTokens: 50,
      completionTokens: 20,
      totalTokens: 70,
    });
    const created = await apiJson<{ proposal: { id: string } }>(admin, "/api/ai/proposals/task", {
      method: "POST",
      json: { instructions: "Create an expiring task." },
    });
    await prismaUnscoped.aiProposal.updateMany({
      where: { id: created.proposal.id, workspaceId },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const confirmed = await request(
      admin,
      `/api/ai/proposals/${created.proposal.id}/confirm`,
      { method: "POST" },
    );
    expect(confirmed.status).toBe(409);
    expect(await taskCount(title)).toBe(0);
  });

  it("releases the token reservation when the provider fails", async () => {
    const before = await aiTokensUsed();
    provider = async () => {
      throw new AiProviderError("The AI provider rejected the request (500).");
    };
    const response = await request(admin, "/api/ai/summarize", {
      method: "POST",
      json: { entityType: "contact", entityId: contactId },
    });
    expect(response.status).toBe(502);
    expect(await aiTokensUsed()).toBe(before);
  });

  it("logs the provider status, model and host when a call fails", async () => {
    provider = async () => {
      throw new AiProviderError("The AI provider rejected the request (401).", 401);
    };
    const warn = spyOn(console, "warn");
    try {
      const response = await request(admin, "/api/ai/summarize", {
        method: "POST",
        json: { entityType: "contact", entityId: contactId },
      });
      expect(response.status).toBe(502);
      const line = warn.mock.calls
        .map((call) => String(call[0]))
        .find((entry) => entry.includes('"message":"ai.provider_failed"'));
      expect(line).toBeTruthy();
      expect(JSON.parse(line!)).toMatchObject({
        message: "ai.provider_failed",
        status: 401,
        model: "test-model",
        host: "ai.example.test",
      });
      const status = await apiJson<{
        provider: { lastFailure: { status: number | null; host: string; error: string } | null };
      }>(admin, "/api/ai/status");
      expect(status.provider.lastFailure).toMatchObject({ status: 401, host: "ai.example.test" });
      expect(status.provider.lastFailure?.error).toContain("rejected the request (401)");
    } finally {
      warn.mockRestore();
    }
  });

  it("names the key and base URL when the provider returns 401", async () => {
    // Bypass the stub so this exercises the real provider response mapping.
    setAiProviderForTests(null);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "invalid api key" } }), {
        status: 401,
      })) as unknown as typeof fetch;
    try {
      const error = (await runAiChat({
        apiKey: "bad-key",
        baseUrl: "https://ai.example.test/v1",
        model: "test-model",
        system: "system",
        user: "user",
        maxOutputTokens: 16,
        timeoutMs: 5_000,
      }).catch((caught) => caught)) as AiProviderError;
      expect(error).toBeInstanceOf(AiProviderError);
      expect(error.status).toBe(401);
      expect(error.message).toBe(
        "The AI provider rejected the API key (401). Check the key source and endpoint host on the AI Copilot page.",
      );
    } finally {
      globalThis.fetch = originalFetch;
      installTestProvider();
    }
  });

  it("refuses a reservation that would exceed the monthly budget", async () => {
    const usage = (await getUsageSummary(workspaceId)).find((row) => row.metric === "ai.tokens")!;
    const { start, end } = usagePeriod();
    await prismaUnscoped.usageCounter.upsert({
      where: {
        workspaceId_metric_periodStart: { workspaceId, metric: "ai.tokens", periodStart: start },
      },
      create: {
        workspaceId,
        metric: "ai.tokens",
        periodStart: start,
        periodEnd: end,
        quantity: usage.limit - 1,
      },
      update: { quantity: usage.limit - 1 },
    });

    await expect(reserveUsage(workspaceId, "ai.tokens", 10)).rejects.toThrow("budget");
    await prismaUnscoped.usageCounter.updateMany({
      where: { workspaceId, metric: "ai.tokens", periodStart: start },
      data: { quantity: 0 },
    });
  });
});
