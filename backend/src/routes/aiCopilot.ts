import { Hono } from "hono";
import { handleRouteError, HttpError, requireWorkspace } from "../lib/http";
import { entitlementGuard } from "../services/entitlements";
import {
  AI_DRAFT_KINDS,
  AI_ENTITY_TYPES,
  AI_PROPOSAL_STATUSES,
  confirmTaskProposal,
  draftForRecord,
  getAiStatus,
  listProposals,
  proposeTask,
  rejectTaskProposal,
  summarizeRecord,
  testAiConnection,
  type AiDraftKind,
  type AiEntityType,
} from "../services/aiCopilot";
import { audit } from "../services/recordWrite";
import { enumValue, optionalString, requiredString } from "../lib/validate";

const aiCopilot = new Hono();

aiCopilot.use("/ai/*", entitlementGuard("ai.copilot"));

function optionalEntity(body: Record<string, unknown>): {
  entityType?: AiEntityType;
  entityId?: string;
} {
  const hasType = body.entityType !== undefined && body.entityType !== null && body.entityType !== "";
  const hasId = typeof body.entityId === "string" && body.entityId.length > 0;
  if (!hasType && !hasId) return {};
  if (!hasType || !hasId) {
    throw new HttpError(400, "Choose both a record type and a record.");
  }
  return {
    entityType: enumValue(body.entityType, AI_ENTITY_TYPES, "Record type"),
    entityId: typeof body.entityId === "string" ? body.entityId : "",
  };
}

aiCopilot.get("/ai/status", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const status = await getAiStatus(workspaceId);
    c.header("Cache-Control", "private, no-store");
    return c.json(status);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/test", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    // The check calls the provider outside the token budget, so keep it with
    // the Super Admin who owns the provider configuration.
    if (user.role !== "super_admin") {
      throw new HttpError(403, "Only a Super Admin can test the AI provider.");
    }
    const result = await testAiConnection(workspaceId);
    await audit(
      user.id,
      "ai.provider_tested",
      "workspace",
      workspaceId,
      `Tested the AI provider (${result.ok ? "ok" : "failed"})`,
      { ok: result.ok, status: result.httpStatus, host: result.host, model: result.model },
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.get("/ai/proposals", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const status = enumValue(c.req.query("status") ?? "pending", AI_PROPOSAL_STATUSES, "Proposal status");
    const proposals = await listProposals({ workspaceId, status });
    c.header("Cache-Control", "private, no-store");
    return c.json({ proposals });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/summarize", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const entityType = enumValue(body.entityType, AI_ENTITY_TYPES, "Record type");
    const entityId = requiredString(body.entityId, "Record", 100);
    const completion = await summarizeRecord({ workspaceId, entityType, entityId });
    c.header("Cache-Control", "private, no-store");
    return c.json({ summary: completion.content, model: completion.model, usage: completion.usage });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/draft", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = enumValue(body.kind, AI_DRAFT_KINDS, "Draft type") as AiDraftKind;
    const instructions = requiredString(body.instructions, "Instructions", 2_000);
    const entity = optionalEntity(body);
    const completion = await draftForRecord({
      workspaceId,
      kind,
      instructions,
      entityType: entity.entityType,
      entityId: entity.entityId,
    });
    c.header("Cache-Control", "private, no-store");
    return c.json({ draft: completion.content, model: completion.model, usage: completion.usage });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/proposals/task", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const instructions = requiredString(body.instructions, "Instructions", 2_000);
    const contactId = optionalString(body.contactId, "Contact", 100);
    const companyId = optionalString(body.companyId, "Company", 100);
    const queueId = optionalString(body.queueId, "Task queue", 100);
    const proposal = await proposeTask({
      workspaceId,
      actorId: user.id,
      actorName: user.name,
      instructions,
      contactId,
      companyId,
      queueId,
    });
    await audit(
      user.id,
      "ai.proposal_created",
      "ai_proposal",
      proposal.id,
      `Copilot proposed task ${proposal.payload.title}`,
      { model: proposal.model, tokens: proposal.usage.totalTokens },
    );
    c.header("Cache-Control", "private, no-store");
    return c.json({ proposal, requiresConfirmation: true }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/proposals/:id/confirm", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const result = await confirmTaskProposal({
      workspaceId,
      actorId: user.id,
      proposalId: c.req.param("id"),
    });
    await audit(
      user.id,
      "ai.proposal_confirmed",
      "task",
      result.task.id,
      `Confirmed Copilot proposal ${result.proposal.id}`,
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

aiCopilot.post("/ai/proposals/:id/reject", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const proposal = await rejectTaskProposal({
      workspaceId,
      proposalId: c.req.param("id"),
    });
    await audit(
      user.id,
      "ai.proposal_rejected",
      "ai_proposal",
      proposal.id,
      `Rejected Copilot proposal ${proposal.id}`,
    );
    c.header("Cache-Control", "private, no-store");
    return c.json({ proposal });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default aiCopilot;
