import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { handleRouteError, isAdminRole, jsonError, requireUser, requireWorkspace } from "../lib/http";
import { audit } from "../services/recordWrite";
import { requiredString, optionalString } from "../lib/validate";
import { emailVerificationRequired } from "../lib/emailVerification";
import { consumeRateLimit, rateLimitClientKey } from "../lib/rateLimit";
import { errorFields, logger } from "../lib/logger";
import {
  BootstrapClaimLostError,
  claimWorkspaceBootstrap,
  failWorkspaceBootstrap,
  finalizeWorkspaceBootstrap,
  setupTokenMatches,
  workspaceCreationAccess,
} from "../lib/workspaceBootstrap";
import {
  effectivePermissions,
  normalizeDataScope,
  parsePermissionList,
  PERMISSION_KEYS,
  roleDefaults,
  serializePermissions,
  type Permission,
} from "../lib/permissions";
import { createDefaultPipeline, NEW_WORKSPACE_DEFAULTS } from "../lib/workspaceDefaults";
import { DEFAULT_PLAN_ID } from "../lib/plans";

const workspaces = new Hono();

class WorkspaceAlreadyJoinedError extends Error {
  constructor() {
    super("You already belong to a workspace.");
    this.name = "WorkspaceAlreadyJoinedError";
  }
}

function inviteTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function parseStringList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "workspace";
}

async function uniqueSlug(name: string) {
  const base = slugify(name);
  let slug = base;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const existing = await prismaUnscoped.workspace.findUnique({ where: { slug }, select: { id: true } });
    if (!existing) return slug;
    slug = `${base}-${randomUUID().slice(0, 6)}`;
  }
  return `${base}-${randomUUID().slice(0, 12)}`;
}

function origin(c: { req: { header: (name: string) => string | undefined } }) {
  return (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? c.req.header("origin") ?? "http://localhost:3000").replace(/\/+$/, "");
}

workspaces.get("/workspaces/invite/:token", async (c) => {
  try {
    const invite = await prismaUnscoped.workspaceInvite.findUnique({
      where: { token: inviteTokenHash(c.req.param("token")) },
      include: { workspace: { select: { name: true } } },
    });
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      return jsonError(c, 404, "This invitation is invalid or has expired.");
    }
    return c.json({ workspace: invite.workspace.name, email: invite.email, role: invite.role });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.post("/workspaces", async (c) => {
  let bootstrapClaim: string | null = null;
  try {
    const { user } = await requireUser(c);
    if (user.workspaceId) return jsonError(c, 409, "You already belong to a workspace.");
    const body = await c.req.json().catch(() => ({}));
    const access = await workspaceCreationAccess(user);
    if (access.bootstrapAllowed && access.bootstrapOwnerConfigured && !access.bootstrapOwnerMatches) {
      logger.warn("bootstrap.owner_email_mismatch", { userId: user.id });
      await audit(
        user.id,
        "bootstrap.owner_email_mismatch",
        "instance",
        null,
        "Rejected a first-workspace claim from a non-owner account",
      ).catch(() => undefined);
      return c.json(
        {
          error: "This first workspace is reserved for the configured Super Admin owner email.",
          code: "BOOTSTRAP_OWNER_MISMATCH",
        },
        403,
      );
    }
    if (access.verificationRequired) {
      return c.json(
        {
          error:
            "Verify your email address before creating a workspace. Only the first workspace on a new instance can be created without verification.",
          code: "EMAIL_VERIFICATION_REQUIRED",
        },
        403,
      );
    }
    if (access.setupTokenRequired) {
      const attempt = await consumeRateLimit(
        `setup-token:${rateLimitClientKey(c)}`,
        5,
        15 * 60_000,
      );
      if (!attempt.ok) {
        logger.warn("bootstrap.setup_token_rate_limited", { userId: user.id });
        await audit(
          user.id,
          "bootstrap.setup_token_rate_limited",
          "instance",
          null,
          "Rate-limited a first-workspace setup-token attempt",
        ).catch(() => undefined);
        c.header("Retry-After", String(attempt.retryAfter));
        return c.json(
          { error: "Too many setup-token attempts. Try again later.", code: "SETUP_TOKEN_RATE_LIMITED" },
          429,
        );
      }
      if (!setupTokenMatches(body.setupToken)) {
        logger.warn("bootstrap.setup_token_rejected", { userId: user.id });
        await audit(
          user.id,
          "bootstrap.setup_token_rejected",
          "instance",
          null,
          "Rejected a first-workspace setup token",
        ).catch(() => undefined);
        return c.json(
          {
            error: "Enter the setup token configured on this server to create the first workspace.",
            code: "SETUP_TOKEN_REQUIRED",
          },
          403,
        );
      }
    }
    const name = requiredString(body.name, "Workspace name", 80);
    if (access.bootstrapAllowed) {
      bootstrapClaim = await claimWorkspaceBootstrap();
      if (!bootstrapClaim) {
        logger.warn("bootstrap.claim_conflict", { userId: user.id });
        return c.json(
          {
            error: "Another account is already setting up the first workspace. Try again shortly.",
            code: "WORKSPACE_BOOTSTRAP_IN_PROGRESS",
          },
          409,
        );
      }
    }
    const slug = await uniqueSlug(name);
    const workspace = await prismaUnscoped.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: { name, slug, ...NEW_WORKSPACE_DEFAULTS },
      });
      await createDefaultPipeline(tx, created.id);
      await tx.workspacePlan.create({
        data: {
          workspaceId: created.id,
          planId: DEFAULT_PLAN_ID,
          source: "default",
          assignedById: user.id,
          notes: "Default plan assigned at workspace creation",
        },
      });
      // A second tab or a repeated request must not move an already-linked
      // user to a new workspace and strand the first one without members.
      const linked = await tx.user.updateMany({
        where: { id: user.id, workspaceId: null },
        data: {
          workspaceId: created.id,
          role: "super_admin",
          ...(bootstrapClaim
            ? { bootstrapSetupRequired: true, bootstrapSetupCompletedAt: null }
            : {}),
        },
      });
      if (linked.count !== 1) throw new WorkspaceAlreadyJoinedError();
      if (bootstrapClaim) {
        await finalizeWorkspaceBootstrap(tx, bootstrapClaim, created.id, user.id);
      }
      return created;
    });
    try {
      await runWithWorkspace(workspace.id, async () => {
        await audit(
          user.id,
          "workspace.created",
          "workspace",
          workspace.id,
          `Created workspace ${workspace.name}`,
        );
      });
    } catch (error) {
      // The workspace and its Super Admin are already durable. Do not turn a
      // failed audit append into an onboarding failure or an orphaned tenant.
      logger.error("bootstrap.audit_failed", {
        workspaceId: workspace.id,
        userId: user.id,
        ...errorFields(error),
      });
    }
    logger.info("bootstrap.workspace_created", {
      workspaceId: workspace.id,
      userId: user.id,
      claimed: Boolean(bootstrapClaim),
    });
    return c.json({ workspace }, 201);
  } catch (error) {
    if (bootstrapClaim) await failWorkspaceBootstrap(bootstrapClaim, error);
    if (error instanceof BootstrapClaimLostError) {
      logger.warn("bootstrap.claim_lost", { ...errorFields(error) });
      return c.json(
        {
          error: "The first-workspace setup took too long and its claim expired. Try again.",
          code: "WORKSPACE_BOOTSTRAP_CLAIM_LOST",
        },
        409,
      );
    }
    if (error instanceof WorkspaceAlreadyJoinedError) {
      return jsonError(c, 409, "You already belong to a workspace.");
    }
    if (bootstrapClaim) logger.error("bootstrap.failed", { ...errorFields(error) });
    return handleRouteError(c, error);
  }
});

workspaces.post("/workspaces/accept", async (c) => {
  try {
    const { user } = await requireUser(c);
    if (emailVerificationRequired() && !user.emailVerified) {
      return c.json(
        {
          error: "Verify your email address before accepting a workspace invitation. Check your inbox for the verification link.",
          code: "EMAIL_VERIFICATION_REQUIRED",
        },
        403,
      );
    }
    if (user.workspaceId) return jsonError(c, 409, "You already belong to a workspace.");
    const body = await c.req.json().catch(() => ({}));
    const token = requiredString(body.token, "Invitation", 200);
    const invite = await prismaUnscoped.workspaceInvite.findUnique({
      where: { token: inviteTokenHash(token) },
    });
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      return jsonError(c, 404, "This invitation is invalid or has expired.");
    }
    if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
      return jsonError(c, 403, "This invitation was issued to a different email address.");
    }
    await prismaUnscoped.$transaction([
      prismaUnscoped.workspaceInvite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } }),
      prismaUnscoped.user.update({
        where: { id: user.id },
        data: {
          workspaceId: invite.workspaceId,
          role: invite.role,
          permissions: invite.permissions,
          dataScope: invite.dataScope,
          teamId: invite.teamId,
        },
      }),
    ]);
    await runWithWorkspace(invite.workspaceId, async () => {
      const mailboxIds = parseStringList(invite.mailboxIds);
      if (mailboxIds.length) {
        const mailboxes = await prisma.mailbox.findMany({
          where: { id: { in: mailboxIds } },
          select: { id: true },
        });
        if (mailboxes.length) {
          await prisma.mailboxAccess.createMany({
            data: mailboxes.map((mailbox) => ({
              workspaceId: invite.workspaceId,
              mailboxId: mailbox.id,
              userId: user.id,
              accessLevel: "view",
              grantedById: invite.invitedById,
            })),
          }).catch(() => undefined);
        }
      }
      await audit(user.id, "workspace.joined", "workspace", invite.workspaceId, `Joined workspace via invitation (${user.email})`, {
        role: invite.role,
        dataScope: invite.dataScope,
        mailboxIds,
      });
    });
    return c.json({ ok: true, workspaceId: invite.workspaceId });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.get("/workspaces/invites", async (c) => {
  try {
    await requireWorkspace(c);
    const invites = await prisma.workspaceInvite.findMany({
      where: { acceptedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        role: true,
        permissions: true,
        dataScope: true,
        teamId: true,
        mailboxIds: true,
        expiresAt: true,
        createdAt: true,
      },
    });
    return c.json({
      invites: invites.map((invite) => ({
        ...invite,
        permissions: parsePermissionList(invite.permissions) ?? [],
        mailboxIds: parseStringList(invite.mailboxIds),
      })),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.post("/workspaces/invites", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const email = requiredString(body.email, "Email", 200).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonError(c, 400, "Enter a valid email address.");
    const role = optionalString(body.role, "Role", 20) ?? "member";
    if (!["member", "admin"].includes(role)) return jsonError(c, 400, "Choose a valid role.");
    if (role === "admin" && !isAdminRole(user.role)) return jsonError(c, 403, "Only an admin can invite another admin.");

    const actorPermissions = effectivePermissions(user);
    let permissions: Permission[] | null = null;
    if (body.permissions !== undefined && body.permissions !== null) {
      if (!Array.isArray(body.permissions)) return jsonError(c, 400, "Permissions must be a list.");
      const invalid = (body.permissions as unknown[]).find(
        (item: unknown) => typeof item !== "string" || !PERMISSION_KEYS.includes(item as Permission),
      );
      if (invalid) return jsonError(c, 400, `Unknown permission: ${String(invalid)}`);
      const requested = body.permissions as Permission[];
      const escalated = requested.find((permission) => !actorPermissions.has(permission));
      if (escalated) return jsonError(c, 403, `You cannot grant the ${escalated} permission.`);
      permissions = [...new Set(requested)];
    }
    if (!isAdminRole(user.role) && permissions === null) {
      const defaults = roleDefaults(role);
      const escalated = defaults.find((permission) => !actorPermissions.has(permission));
      if (escalated) {
        return jsonError(c, 403, `Choose invitation permissions you already hold; ${escalated} is not one.`);
      }
    }
    const dataScope = normalizeDataScope(body.dataScope);
    if (!isAdminRole(user.role) && dataScope !== "own" && dataScope !== "team") {
      return jsonError(c, 403, "Only an admin can invite a workspace-wide user.");
    }
    let teamId =
      body.teamId === undefined || body.teamId === null || body.teamId === ""
        ? null
        : String(body.teamId);
    if (!isAdminRole(user.role)) {
      if (teamId && teamId !== user.teamId) {
        return jsonError(c, 403, "You can only invite members into your own team.");
      }
      if (dataScope === "team") {
        if (!user.teamId) return jsonError(c, 400, "Join a team before inviting a team-scoped member.");
        teamId = user.teamId;
      }
    }
    if (teamId) {
      const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
      if (!team) return jsonError(c, 400, "That team could not be found.");
    }
    const mailboxIds: string[] = Array.isArray(body.mailboxIds)
      ? [...new Set((body.mailboxIds as unknown[]).filter((item: unknown): item is string => typeof item === "string"))]
      : [];
    if (mailboxIds.length && !isAdminRole(user.role)) {
      return jsonError(c, 403, "Only an admin can grant mailbox access in an invitation.");
    }
    if (mailboxIds.length) {
      const count = await prisma.mailbox.count({ where: { id: { in: mailboxIds } } });
      if (count !== mailboxIds.length) return jsonError(c, 400, "One or more mailboxes could not be found.");
    }

    const existing = await prisma.workspaceInvite.findFirst({
      where: { email, acceptedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    if (existing) return jsonError(c, 409, "A pending invitation already exists for that email.");

    const token = randomUUID().replace(/-/g, "");
    const invite = await prisma.workspaceInvite.create({
      data: {
        workspaceId: user.workspaceId!,
        email,
        role,
        token: inviteTokenHash(token),
        permissions: permissions ? serializePermissions(permissions) : null,
        dataScope,
        teamId,
        mailboxIds: mailboxIds.length ? JSON.stringify(mailboxIds) : null,
        invitedById: user.id,
        expiresAt: new Date(Date.now() + 7 * 86400000),
      },
    });
    await audit(user.id, "workspace.invited", "user", null, `Invited ${email} as ${role}`, {
      email,
      role,
      dataScope,
      permissions: permissions ?? "role defaults",
      teamId,
      mailboxIds,
    });
    return c.json(
      {
        invite: {
          id: invite.id,
          email: invite.email,
          role: invite.role,
          permissions: permissions ?? [],
          dataScope: invite.dataScope,
          teamId: invite.teamId,
          mailboxIds,
          expiresAt: invite.expiresAt,
          createdAt: invite.createdAt,
          // Returned only once, at creation time. The database stores a hash.
          token,
        },
        token,
        url: `${origin(c)}/signup?invite=${token}`,
      },
      201,
    );
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.delete("/workspaces/invites/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const invite = await prisma.workspaceInvite.findUnique({ where: { id: c.req.param("id") } });
    if (!invite || invite.acceptedAt) return jsonError(c, 404, "That invitation could not be found.");
    if (isAdminRole(invite.role) && !isAdminRole(user.role)) {
      return jsonError(c, 403, "Only an admin can revoke an administrator invitation.");
    }
    await prisma.workspaceInvite.delete({ where: { id: invite.id } });
    await audit(user.id, "workspace.invite_revoked", "user", null, `Revoked invitation for ${invite.email}`, { email: invite.email });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.get("/workspaces/current", async (c) => {
  try {
    const { workspaceId } = await requireWorkspace(c);
    const workspace = await prismaUnscoped.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace) return jsonError(c, 404, "That workspace could not be found.");
    return c.json({ workspace });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default workspaces;
