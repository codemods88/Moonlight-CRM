import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { prisma, prismaUnscoped } from "../lib/prisma";
import { handleRouteError, HttpError, isAdminRole, jsonError, requireWorkspace } from "../lib/http";
import {
  effectivePermissions,
  hasPermission,
  isValidDataScope,
  parsePermissionList,
  PERMISSIONS,
  PERMISSION_KEYS,
  serializePermissions,
  type Permission,
} from "../lib/permissions";
import { audit } from "../services/recordWrite";
import { verifyAuditChain } from "../services/auditChain";
import { optionalString, requiredString } from "../lib/validate";
import { csvResponse, toCsv } from "../lib/csv";
import { emailVerificationPolicy, emailVerificationWarnings } from "../lib/emailVerification";
import { sendSystemEmail } from "../services/systemEmail";
import { canManageInstanceBackups } from "../services/instanceBackups";
import {
  getWorkspaceSettings,
  isWorkspaceCurrency,
  isWorkspaceDateFormat,
  isValidWorkspaceTimezone,
  WORKSPACE_SETTINGS_SELECT,
  type WorkspaceSettings,
} from "../lib/workspaceSettings";

const settings = new Hono();

const AUDIT_PAGE_SIZES = [25, 50, 100];

function auditPagination(c: { req: { query: (key: string) => string | undefined } }) {
  const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
  const requested = Number(c.req.query("pageSize") ?? 25) || 25;
  const pageSize = AUDIT_PAGE_SIZES.includes(requested) ? requested : 25;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

function auditWhere(c: { req: { query: (key: string) => string | undefined } }): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  const q = c.req.query("q")?.trim();
  if (q) {
    where.OR = [{ summary: { contains: q } }, { actor: { is: { name: { contains: q } } } }];
  }
  const action = c.req.query("action")?.trim();
  if (action) where.action = { contains: action };
  const actorId = c.req.query("actorId")?.trim();
  if (actorId) where.actorId = actorId;
  for (const key of ["from", "to"] as const) {
    const value = c.req.query(key)?.trim();
    if (!value) continue;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new HttpError(400, "Use a valid date for the audit filter.");
    where.createdAt = key === "from" ? { gte: date } : { ...(where.createdAt as object), lte: date };
  }
  return where;
}

function serialiseAudit(row: {
  id: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  metadata: string | null;
  createdAt: Date;
  actor: { id: string; name: string } | null;
}) {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata) {
    try {
      const parsed = JSON.parse(row.metadata) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      /* legacy or malformed metadata stays hidden */
    }
  }
  return {
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    summary: row.summary,
    metadata,
    createdAt: row.createdAt,
    actor: row.actor,
  };
}

settings.get("/settings", async (c) => {
  try {
    const { user: viewer, workspaceId } = await requireWorkspace(c);
    const [users, teams, pipelines, contacts, companies, deals, tickets, workspace] = await Promise.all([
      prisma.user.findMany({
        include: { team: { select: { id: true, name: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.team.findMany({
        include: { lead: { select: { id: true, name: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.pipeline.findMany({ include: { stages: { orderBy: { order: "asc" } } }, orderBy: { name: "asc" } }),
      prisma.contact.count({ where: { deletedAt: null } }),
      prisma.company.count({ where: { deletedAt: null } }),
      prisma.deal.count({ where: { deletedAt: null } }),
      prisma.ticket.count({ where: { deletedAt: null } }),
      getWorkspaceSettings(workspaceId),
    ]);
    // GET /settings is MFA-exempt so an administrator can reach the Security
    // section and enroll. Until they do, return the same member-safe shell:
    // directory, workspace settings, and no administrative data.
    const mfaPending = Boolean(
      workspace?.requireMfaForAdmins &&
        isAdminRole(viewer.role) &&
        !viewer.twoFactorEnabled,
    );
    const canManage = !mfaPending && hasPermission(viewer, "users.manage");
    const canInvite = !mfaPending && hasPermission(viewer, "users.invite");
    const canManageSettings = !mfaPending && hasPermission(viewer, "settings.manage");
    const canAudit = !mfaPending && hasPermission(viewer, "audit.read");
    const canManageApiKeys = !mfaPending && hasPermission(viewer, "api_keys.manage");
    const canManageBackups = mfaPending
      ? false
      : await canManageInstanceBackups(viewer.role, viewer.email);
    const setupWarnings =
      isAdminRole(viewer.role) && !mfaPending
        ? emailVerificationWarnings(await prismaUnscoped.workspace.count())
        : undefined;
    const auditLogs = canAudit
      ? await prisma.auditLog.findMany({
          orderBy: { createdAt: "desc" },
          take: 20,
          include: { actor: { select: { id: true, name: true } } },
        })
      : undefined;
    return c.json({
      users: users.map((user) => {
        const directory = {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
          role: user.role,
          jobTitle: user.jobTitle,
          team: user.team,
        };
        // A member without users.manage only needs the directory. Account
        // activity and authorization details stay on the server for managers.
        return canManage
          ? {
              ...directory,
              lastActiveAt: user.lastActiveAt,
              disabledAt: user.disabledAt,
              twoFactorEnabled: user.twoFactorEnabled,
              permissions: parsePermissionList(user.permissions),
              effectivePermissions: [...effectivePermissions(user)],
              dataScope: user.dataScope,
            }
          : directory;
      }),
      teams,
      pipelines,
      counts: { contacts, companies, deals, tickets },
      auditLogs,
      canManage,
      canInvite,
      canManageSettings,
      canAudit,
      canManageApiKeys,
      canManageBackups,
      setupWarnings,
      permissionCatalog: canManage ? PERMISSIONS : undefined,
      workspace,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.get("/settings/audit", async (c) => {
  try {
    await requireWorkspace(c);
    const where = auditWhere(c);
    const { page, pageSize, skip, take } = auditPagination(c);
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: { actor: { select: { id: true, name: true } } },
      }),
    ]);
    return c.json({ rows: rows.map(serialiseAudit), total, page, pageSize });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.get("/settings/audit/verify", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const rawLimit = c.req.query("limit");
    const rawAfter = c.req.query("after");
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      if (!/^\d+$/.test(rawLimit)) throw new HttpError(400, "limit must be a whole number.");
      limit = Number(rawLimit);
      if (limit < 1 || limit > 10000) {
        throw new HttpError(400, "limit must be between 1 and 10000.");
      }
    }
    let afterSequence: number | undefined;
    if (rawAfter !== undefined) {
      if (!/^\d+$/.test(rawAfter)) throw new HttpError(400, "after must be a whole number.");
      afterSequence = Number(rawAfter);
      if (!Number.isSafeInteger(afterSequence)) throw new HttpError(400, "after is too large.");
    }
    const result = await verifyAuditChain(user.workspaceId, { limit, afterSequence });
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.get("/settings/audit/export", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const where = auditWhere(c);
    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 10000,
      include: { actor: { select: { id: true, name: true } } },
    });
    const csv = toCsv(
      [
        { key: "createdAt", label: "Created at" },
        { key: "action", label: "Action" },
        { key: "actor", label: "Actor" },
        { key: "entityType", label: "Entity type" },
        { key: "entityId", label: "Entity id" },
        { key: "summary", label: "Summary" },
        { key: "metadata", label: "Metadata" },
      ],
      rows.map((row) => ({
        createdAt: row.createdAt.toISOString(),
        action: row.action,
        actor: row.actor?.name ?? "System",
        entityType: row.entityType,
        entityId: row.entityId ?? "",
        summary: row.summary,
        metadata: row.metadata ?? "",
      })),
    );
    await audit(user.id, "audit.exported", "audit_log", null, `Exported ${rows.length} audit entries (CSV)`, {
      format: "csv",
      filters: {
        q: c.req.query("q") ?? null,
        action: c.req.query("action") ?? null,
        actorId: c.req.query("actorId") ?? null,
        from: c.req.query("from") ?? null,
        to: c.req.query("to") ?? null,
      },
    });
    return csvResponse(csv, "moonlight-audit-log.csv");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/** Machine-readable audit export for SIEM ingestion and retention tooling. */
settings.get("/settings/audit/export.json", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const where = auditWhere(c);
    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 10000,
      include: { actor: { select: { id: true, name: true } } },
    });
    await audit(user.id, "audit.exported", "audit_log", null, `Exported ${rows.length} audit entries (JSON)`, {
      format: "json",
      filters: {
        q: c.req.query("q") ?? null,
        action: c.req.query("action") ?? null,
        actorId: c.req.query("actorId") ?? null,
        from: c.req.query("from") ?? null,
        to: c.req.query("to") ?? null,
      },
    });
    c.header("Cache-Control", "private, no-store");
    return c.json({
      exportedAt: new Date().toISOString(),
      count: rows.length,
      rows: rows.map(serialiseAudit),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.post("/settings/test-email", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    if (!isAdminRole(user.role)) {
      return jsonError(c, 403, "Only an administrator can test email delivery.");
    }
    const policy = emailVerificationPolicy();
    if (!policy.deliveryConfigured) {
      return c.json(
        {
          error:
            "Email delivery is not configured in this server process. Set SMTP_URL or EMAIL_OUTBOX_DIR in the server environment and restart the API; a mailbox added under Settings → Mailboxes does not deliver verification email.",
          code: "EMAIL_DELIVERY_NOT_CONFIGURED",
        },
        400,
      );
    }
    await sendSystemEmail({
      to: user.email,
      subject: "Moonlight CRM email delivery test",
      text: "This message confirms that Moonlight CRM can deliver transactional email.",
    });
    await audit(user.id, "settings.test_email", "workspace", user.workspaceId, "Sent an email delivery test", {
      mode: policy.deliveryMode,
    });
    return c.json({ ok: true, mode: policy.deliveryMode, delivered: policy.deliveryMode === "smtp" });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.post("/settings/teams", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Team name", 80);
    const description = optionalString(body.description, "Description", 200);
    const existing = await prisma.team.findFirst({ where: { name } });
    if (existing) return jsonError(c, 400, "A team with that name already exists.");
    const team = await prisma.team.create({
      data: { name, description },
      include: { lead: { select: { id: true, name: true } } },
    });
    await audit(actor.id, "team.created", "team", team.id, `Created team ${team.name}`);
    return c.json({ team }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/teams/:id", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const team = await prisma.team.findUnique({ where: { id: c.req.param("id") } });
    if (!team) return jsonError(c, 404, "That team could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: { name?: string; description?: string | null; leadId?: string | null } = {};

    if (body.name !== undefined) {
      const name = requiredString(body.name, "Team name", 80);
      const duplicate = await prisma.team.findFirst({ where: { name, id: { not: team.id } } });
      if (duplicate) return jsonError(c, 400, "A team with that name already exists.");
      data.name = name;
    }
    if (body.description !== undefined) {
      data.description = optionalString(body.description, "Description", 200);
    }
    if (body.leadId !== undefined) {
      const leadId = body.leadId === null || body.leadId === "" ? null : String(body.leadId);
      if (leadId) {
        const lead = await prisma.user.findUnique({
          where: { id: leadId },
          select: { id: true, teamId: true, disabledAt: true },
        });
        if (!lead) return jsonError(c, 400, "That team lead could not be found.");
        if (lead.disabledAt) return jsonError(c, 400, "A suspended member cannot lead a team.");
        if (lead.teamId !== team.id) {
          return jsonError(c, 400, "A team lead must be a member of that team.");
        }
      }
      data.leadId = leadId;
    }

    const before = { name: team.name, description: team.description, leadId: team.leadId };
    const updated = await prisma.team.update({
      where: { id: team.id },
      data,
      include: { lead: { select: { id: true, name: true } } },
    });
    await audit(actor.id, "team.updated", "team", team.id, `Updated team ${updated.name}`, {
      before,
      after: { name: updated.name, description: updated.description, leadId: updated.leadId },
    });
    return c.json({ team: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.delete("/settings/teams/:id", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const team = await prisma.team.findUnique({
      where: { id: c.req.param("id") },
      select: { id: true, name: true, leadId: true },
    });
    if (!team) return jsonError(c, 404, "That team could not be found.");

    const membersUnassigned = await prisma.$transaction(async (tx) => {
      const unassigned = await tx.user.updateMany({ where: { teamId: team.id }, data: { teamId: null } });
      await tx.team.delete({ where: { id: team.id } });
      return unassigned.count;
    });
    await audit(actor.id, "team.deleted", "team", team.id, `Deleted team ${team.name}`, {
      membersUnassigned,
      leadId: team.leadId,
    });
    return c.json({ ok: true, membersUnassigned });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/**
 * Access-review export for administrators: the directory, role, scope and
 * sign-in posture in one file, so permissions can be reconciled off-platform.
 */
settings.get("/settings/users/export", async (c) => {
  try {
    const { user: actor, workspaceId } = await requireWorkspace(c);
    const users = await prisma.user.findMany({
      include: { team: { select: { name: true } } },
      orderBy: { name: "asc" },
    });
    const csv = toCsv(
      [
        { key: "name", label: "Name" },
        { key: "email", label: "Email" },
        { key: "role", label: "Role" },
        { key: "status", label: "Status" },
        { key: "team", label: "Team" },
        { key: "jobTitle", label: "Job title" },
        { key: "dataScope", label: "Record scope" },
        { key: "permissions", label: "Explicit permissions" },
        { key: "twoFactor", label: "MFA" },
        { key: "emailVerified", label: "Email verified" },
        { key: "lastActiveAt", label: "Last active" },
        { key: "createdAt", label: "Created at" },
      ],
      users.map((row) => ({
        name: row.name,
        email: row.email,
        role: row.role,
        status: row.disabledAt ? "Suspended" : "Active",
        team: row.team?.name ?? "",
        jobTitle: row.jobTitle ?? "",
        dataScope: row.dataScope,
        permissions: (parsePermissionList(row.permissions) ?? []).join(" "),
        twoFactor: row.twoFactorEnabled ? "Yes" : "No",
        emailVerified: row.emailVerified ? "Yes" : "No",
        lastActiveAt: row.lastActiveAt ? row.lastActiveAt.toISOString() : "",
        createdAt: row.createdAt.toISOString(),
      })),
    );
    await audit(actor.id, "users.exported", "workspace", workspaceId, `Exported ${users.length} users`, {
      count: users.length,
    });
    return csvResponse(csv, "moonlight-users.csv");
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/users/:id", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const target = await prisma.user.findUnique({ where: { id: c.req.param("id") } });
    if (!target || target.workspaceId !== actor.workspaceId) {
      return jsonError(c, 404, "That user could not be found.");
    }

    const actorIsSuper = actor.role === "super_admin";
    const actorIsAdmin = isAdminRole(actor.role);
    if (!actorIsAdmin && (target.teamId ?? null) !== (actor.teamId ?? null)) {
      return jsonError(c, 403, "You can only manage members of your own team.");
    }
    if (target.role === "super_admin" && !actorIsSuper) {
      return jsonError(c, 403, "Only a Super Admin can change another Super Admin.");
    }
    if (isAdminRole(target.role) && !actorIsAdmin) {
      return jsonError(c, 403, "Only an admin can change another administrator.");
    }

    const body = await c.req.json().catch(() => ({}));
    const data: {
      role?: string;
      jobTitle?: string | null;
      teamId?: string | null;
      disabledAt?: Date | null;
      permissions?: string | null;
      dataScope?: string;
    } = {};

    if (body.role !== undefined) {
      if (!actorIsAdmin) return jsonError(c, 403, "Only an admin can change roles.");
      const role = requiredString(body.role, "Role", 40);
      if (!["super_admin", "admin", "member"].includes(role)) return jsonError(c, 400, "Choose a valid role.");
      if (role === "super_admin" && !actorIsSuper) {
        return jsonError(c, 403, "Only a Super Admin can grant Super Admin access.");
      }
      if (target.id === actor.id && role !== target.role) {
        return jsonError(c, 400, "You cannot change your own role.");
      }
      if (target.role === "super_admin" && role !== "super_admin") {
        const activeRemaining = await prisma.user.count({
          where: { workspaceId: actor.workspaceId, role: "super_admin", disabledAt: null, id: { not: target.id } },
        });
        if (activeRemaining < 1) return jsonError(c, 400, "At least one active Super Admin must remain.");
      }
      data.role = role;
    }

    if (body.permissions !== undefined) {
      if (body.permissions === null) {
        if (!actorIsAdmin) {
          const actorPermissions = effectivePermissions(actor);
          const defaults = effectivePermissions({ ...target, permissions: null });
          const escalated = [...defaults].find((permission) => !actorPermissions.has(permission));
          if (escalated) {
            return jsonError(c, 403, `You cannot grant the ${escalated} permission.`);
          }
        }
        data.permissions = null;
      } else {
        if (!Array.isArray(body.permissions)) return jsonError(c, 400, "Permissions must be a list.");
        const requested = (body.permissions as unknown[]).filter(
          (item: unknown): item is Permission =>
            typeof item === "string" && PERMISSION_KEYS.includes(item as Permission),
        );
        const invalid = (body.permissions as unknown[]).find(
          (item: unknown) => typeof item !== "string" || !PERMISSION_KEYS.includes(item as Permission),
        );
        if (invalid) return jsonError(c, 400, `Unknown permission: ${String(invalid)}`);
        const actorPermissions = effectivePermissions(actor);
        const escalated = requested.find((item: Permission) => !actorPermissions.has(item));
        if (escalated) return jsonError(c, 403, `You cannot grant the ${escalated} permission.`);
        data.permissions = serializePermissions(requested as Permission[]);
      }
    }

    if (body.dataScope !== undefined) {
      if (!isValidDataScope(body.dataScope)) return jsonError(c, 400, "Choose workspace, team or own record access.");
      if (!actorIsAdmin && body.dataScope === "workspace") {
        return jsonError(c, 403, "Only an admin can grant workspace-wide record access.");
      }
      data.dataScope = body.dataScope;
    }

    if (body.jobTitle !== undefined) data.jobTitle = optionalString(body.jobTitle, "Job title", 120);
    if (body.teamId !== undefined) {
      if (!actorIsAdmin) {
        return jsonError(c, 403, "Only an admin can change team membership.");
      }
      if (body.teamId === null || body.teamId === "") {
        data.teamId = null;
      } else {
        const team = await prisma.team.findUnique({ where: { id: String(body.teamId) } });
        if (!team) return jsonError(c, 400, "That team no longer exists.");
        data.teamId = team.id;
      }
    }
    if (body.disabled !== undefined) {
      const disabled = Boolean(body.disabled);
      if (disabled && target.id === actor.id) return jsonError(c, 400, "You cannot suspend your own account.");
      if (disabled && target.role === "super_admin") {
        const activeRemaining = await prisma.user.count({
          where: { workspaceId: actor.workspaceId, role: "super_admin", disabledAt: null, id: { not: target.id } },
        });
        if (activeRemaining < 1) return jsonError(c, 400, "At least one active Super Admin must remain.");
      }
      data.disabledAt = disabled ? new Date() : null;
    }

    const before = {
      role: target.role,
      jobTitle: target.jobTitle,
      teamId: target.teamId,
      disabledAt: target.disabledAt,
      permissions: parsePermissionList(target.permissions),
      dataScope: target.dataScope,
    };
    const updated = await prisma.$transaction(async (tx) => {
      if (
        target.role === "super_admin" &&
        ((data.role !== undefined && data.role !== "super_admin") || data.disabledAt)
      ) {
        const activeRemaining = await tx.user.count({
          where: { workspaceId: actor.workspaceId, role: "super_admin", disabledAt: null, id: { not: target.id } },
        });
        if (activeRemaining < 1) throw new HttpError(400, "At least one active Super Admin must remain.");
      }
      const next = await tx.user.update({
        where: { id: target.id },
        data,
        include: { team: { select: { id: true, name: true } } },
      });
      if (data.teamId !== undefined && target.teamId && data.teamId !== target.teamId) {
        await tx.team.updateMany({
          where: { id: target.teamId, leadId: target.id },
          data: { leadId: null },
        });
      }
      if (data.disabledAt || (data.role !== undefined && data.role !== target.role)) {
        await tx.apiKey.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      if (data.disabledAt) {
        await tx.team.updateMany({ where: { leadId: target.id }, data: { leadId: null } });
        await tx.session.deleteMany({ where: { userId: target.id } });
        // Offboarding also releases the user's shared mailboxes: direct grants
        // end and their open conversations return to the unassigned queue.
        await tx.mailboxAccess.deleteMany({ where: { userId: target.id } });
        await tx.conversation.updateMany({
          where: { assigneeId: target.id },
          data: { assigneeId: null, slaDueAt: null, slaNotifiedAt: null },
        });
      }
      return next;
    }, { isolationLevel: "Serializable" });
    await audit(actor.id, "user.updated", "user", target.id, `Updated access for ${target.name}`, {
      before,
      after: {
        role: updated.role,
        jobTitle: updated.jobTitle,
        teamId: updated.teamId,
        disabledAt: updated.disabledAt,
        permissions: parsePermissionList(updated.permissions),
        dataScope: updated.dataScope,
      },
    });
    return c.json({
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        image: updated.image,
        role: updated.role,
        jobTitle: updated.jobTitle,
        team: updated.team,
        lastActiveAt: updated.lastActiveAt,
        disabledAt: updated.disabledAt,
        permissions: parsePermissionList(updated.permissions),
        effectivePermissions: [...effectivePermissions(updated)],
        dataScope: updated.dataScope,
        twoFactorEnabled: updated.twoFactorEnabled,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.post("/settings/users/:id/sign-out", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const target = await prisma.user.findUnique({ where: { id: c.req.param("id") } });
    if (!target || target.workspaceId !== actor.workspaceId) {
      return jsonError(c, 404, "That user could not be found.");
    }
    if (target.role === "super_admin" && actor.role !== "super_admin") {
      return jsonError(c, 403, "Only a Super Admin can revoke another Super Admin's sessions.");
    }
    if (isAdminRole(target.role) && !isAdminRole(actor.role)) {
      return jsonError(c, 403, "Only an admin can revoke another administrator's sessions.");
    }
    const result = await prisma.session.deleteMany({ where: { userId: target.id } });
    await audit(actor.id, "user.signed_out", "user", target.id, `Revoked sessions for ${target.name}`, {
      sessions: result.count,
    });
    return c.json({ ok: true, revoked: result.count });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.delete("/settings/users/:id", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const target = await prisma.user.findUnique({ where: { id: c.req.param("id") } });
    if (!target || target.workspaceId !== actor.workspaceId) {
      return jsonError(c, 404, "That user could not be found.");
    }
    if (target.id === actor.id) return jsonError(c, 400, "You cannot delete your own account.");
    if (isAdminRole(target.role) && !isAdminRole(actor.role)) {
      return jsonError(c, 403, "Only an admin can delete another administrator.");
    }
    if (target.role === "super_admin") {
      if (actor.role !== "super_admin") {
        return jsonError(c, 403, "Only a Super Admin can delete another Super Admin.");
      }
      const activeRemaining = await prisma.user.count({
        where: { workspaceId: actor.workspaceId, role: "super_admin", disabledAt: null, id: { not: target.id } },
      });
      if (activeRemaining < 1) return jsonError(c, 400, "At least one active Super Admin must remain.");
    }

    const body = await c.req.json().catch(() => ({}));
    const requestedRecipient = typeof body.transferToId === "string" ? body.transferToId : "";
    const recipient = requestedRecipient
      ? await prisma.user.findFirst({
          where: { id: requestedRecipient, workspaceId: actor.workspaceId, disabledAt: null },
        })
      : actor;
    if (!recipient || recipient.id === target.id) {
      return jsonError(c, 400, "Choose an active workspace member to receive the records.");
    }

    const transferred = await prisma.$transaction(async (tx) => {
      if (target.role === "super_admin") {
        const activeRemaining = await tx.user.count({
          where: { workspaceId: actor.workspaceId, role: "super_admin", disabledAt: null, id: { not: target.id } },
        });
        if (activeRemaining < 1) throw new HttpError(400, "At least one active Super Admin must remain.");
      }
      const counts: Record<string, number> = {};
      const operations: [string, Promise<{ count: number }>][] = [
        ["companies", tx.company.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["contacts", tx.contact.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["deals", tx.deal.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["tickets", tx.ticket.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["tasks", tx.task.updateMany({ where: { assigneeId: target.id }, data: { assigneeId: recipient.id } })],
        ["activities", tx.activity.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["sequences", tx.sequence.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["conversations", tx.conversation.updateMany({ where: { assigneeId: target.id }, data: { assigneeId: recipient.id } })],
        ["templates", tx.emailTemplate.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["imports", tx.import.updateMany({ where: { importedById: target.id }, data: { importedById: recipient.id } })],
        ["savedViews", tx.savedView.updateMany({ where: { ownerId: target.id }, data: { ownerId: recipient.id } })],
        ["activityComments", tx.activityComment.updateMany({ where: { authorId: target.id }, data: { authorId: recipient.id } })],
      ];
      for (const [label, promise] of operations) {
        const result = await promise;
        counts[label] = result.count;
      }
      await tx.apiKey.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.serviceAccount.deleteMany({ where: { createdById: target.id } });
      await tx.session.deleteMany({ where: { userId: target.id } });
      await tx.account.deleteMany({ where: { userId: target.id } });
      await tx.user.delete({ where: { id: target.id } });
      return counts;
    }, { isolationLevel: "Serializable" });
    const total = Object.values(transferred).reduce((sum, count) => sum + count, 0);
    await audit(actor.id, "user.deleted", "user", target.id, `Deleted ${target.name} and transferred ${total} records`, {
      email: target.email,
      transferred,
      transferToId: recipient.id,
    });
    return c.json({ ok: true, transferred });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/workspace", async (c) => {
  try {
    const { user: actor, workspaceId } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const current = await getWorkspaceSettings(workspaceId);
    if (!current) return jsonError(c, 404, "That workspace could not be found.");

    const data: Prisma.WorkspaceUpdateInput = {};
    const before: Partial<WorkspaceSettings> = {};
    const changed: string[] = [];

    if (body.teamScoping !== undefined) {
      if (typeof body.teamScoping !== "boolean") return jsonError(c, 400, "teamScoping must be true or false.");
      data.teamScoping = body.teamScoping;
      before.teamScoping = current.teamScoping;
      changed.push("team record scoping");
    }

    if (body.requireMfaForAdmins !== undefined) {
      if (typeof body.requireMfaForAdmins !== "boolean") {
        return jsonError(c, 400, "requireMfaForAdmins must be true or false.");
      }
      if (actor.role !== "super_admin") {
        return jsonError(c, 403, "Only a Super Admin can require MFA for administrators.");
      }
      if (body.requireMfaForAdmins && !actor.twoFactorEnabled) {
        return jsonError(c, 400, "Enable MFA on your own account before requiring it for administrators.");
      }
      data.requireMfaForAdmins = body.requireMfaForAdmins;
      before.requireMfaForAdmins = current.requireMfaForAdmins;
      changed.push("MFA requirement");
    }

    if (body.currency !== undefined) {
      const currency = String(body.currency ?? "").trim().toUpperCase();
      if (!isWorkspaceCurrency(currency)) return jsonError(c, 400, "Choose a supported currency.");
      if (currency !== current.currency && actor.role !== "super_admin") {
        return jsonError(c, 403, "Only a Super Admin can change the workspace currency.");
      }
      data.currency = currency;
      before.currency = current.currency;
      changed.push("currency");
    }

    if (body.timezone !== undefined) {
      const timezone = String(body.timezone ?? "").trim();
      if (!isValidWorkspaceTimezone(timezone)) return jsonError(c, 400, "Choose a valid IANA timezone.");
      data.timezone = timezone;
      before.timezone = current.timezone;
      changed.push("timezone");
    }

    if (body.dateFormat !== undefined) {
      const dateFormat = String(body.dateFormat ?? "").trim();
      if (!isWorkspaceDateFormat(dateFormat)) return jsonError(c, 400, "Choose a supported date format.");
      data.dateFormat = dateFormat;
      before.dateFormat = current.dateFormat;
      changed.push("date format");
    }

    if (body.timeFormat !== undefined) {
      const timeFormat = String(body.timeFormat ?? "").trim();
      if (!["12h", "24h"].includes(timeFormat)) return jsonError(c, 400, "Time format must be 12h or 24h.");
      data.timeFormat = timeFormat;
      before.timeFormat = current.timeFormat;
      changed.push("time format");
    }

    if (body.weekStartsOn !== undefined) {
      const weekStartsOn = Number(body.weekStartsOn);
      if (!Number.isInteger(weekStartsOn) || ![0, 1].includes(weekStartsOn)) {
        return jsonError(c, 400, "The week must start on Sunday or Monday.");
      }
      data.weekStartsOn = weekStartsOn;
      before.weekStartsOn = current.weekStartsOn;
      changed.push("week start");
    }

    if (body.currencyDecimals !== undefined) {
      const currencyDecimals = Number(body.currencyDecimals);
      if (!Number.isInteger(currencyDecimals) || currencyDecimals < 0 || currencyDecimals > 3) {
        return jsonError(c, 400, "Currency decimals must be a whole number from 0 to 3.");
      }
      data.currencyDecimals = currencyDecimals;
      before.currencyDecimals = current.currencyDecimals;
      changed.push("currency decimals");
    }

    if (body.thousandsSeparator !== undefined || body.decimalSeparator !== undefined) {
      const thousandsSeparator = String(body.thousandsSeparator ?? current.thousandsSeparator);
      const decimalSeparator = String(body.decimalSeparator ?? current.decimalSeparator);
      if (![",", ".", " "].includes(thousandsSeparator) || ![",", "."].includes(decimalSeparator)) {
        return jsonError(c, 400, "Choose a valid thousands or decimal separator.");
      }
      if (thousandsSeparator === decimalSeparator) {
        return jsonError(c, 400, "The thousands and decimal separators must be different.");
      }
      if (body.thousandsSeparator !== undefined) {
        data.thousandsSeparator = thousandsSeparator;
        before.thousandsSeparator = current.thousandsSeparator;
        changed.push("thousands separator");
      }
      if (body.decimalSeparator !== undefined) {
        data.decimalSeparator = decimalSeparator;
        before.decimalSeparator = current.decimalSeparator;
        changed.push("decimal separator");
      }
    }

    if (body.currencyPosition !== undefined) {
      const currencyPosition = String(body.currencyPosition ?? "").trim();
      if (!["before", "after"].includes(currencyPosition)) {
        return jsonError(c, 400, "The currency symbol must come before or after the amount.");
      }
      data.currencyPosition = currencyPosition;
      before.currencyPosition = current.currencyPosition;
      changed.push("currency position");
    }

    if (body.fiscalYearStartMonth !== undefined) {
      const fiscalYearStartMonth = Number(body.fiscalYearStartMonth);
      if (!Number.isInteger(fiscalYearStartMonth) || fiscalYearStartMonth < 1 || fiscalYearStartMonth > 12) {
        return jsonError(c, 400, "The fiscal year must start in a month from 1 to 12.");
      }
      data.fiscalYearStartMonth = fiscalYearStartMonth;
      before.fiscalYearStartMonth = current.fiscalYearStartMonth;
      changed.push("fiscal year start month");
    }

    if (body.brandColor !== undefined) {
      const brandColor = String(body.brandColor ?? "").trim();
      if (!/^#[0-9a-f]{6}$/i.test(brandColor)) return jsonError(c, 400, "Choose a six-digit hex brand color.");
      data.brandColor = brandColor.toUpperCase();
      before.brandColor = current.brandColor;
      changed.push("brand color");
    }

    if (body.logoDataUrl !== undefined) {
      const rawLogo = body.logoDataUrl;
      const logoDataUrl = rawLogo === null || rawLogo === "" ? null : String(rawLogo);
      if (logoDataUrl) {
        // A 120 KB image becomes roughly 160 KB once base64-encoded in a data URL.
        if (logoDataUrl.length > 200000) return jsonError(c, 400, "The logo must be 120 KB or smaller.");
        if (!/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(logoDataUrl)) {
          return jsonError(c, 400, "Upload a PNG, JPEG, WebP or GIF image.");
        }
      }
      data.logoDataUrl = logoDataUrl;
      // Do not copy the full data URL into audit metadata.
      changed.push("workspace logo");
    }

    for (const key of ["notifyDealAssigned", "notifyTaskDue", "notifyInbox"] as const) {
      if (body[key] === undefined) continue;
      if (typeof body[key] !== "boolean") return jsonError(c, 400, `${key} must be true or false.`);
      data[key] = body[key];
      before[key] = current[key];
      changed.push(key);
    }

    if (Object.keys(data).length === 0) return jsonError(c, 400, "No workspace settings were provided.");

    const workspace = await prismaUnscoped.workspace.update({
      where: { id: workspaceId },
      data,
      select: WORKSPACE_SETTINGS_SELECT,
    });
    const after: Partial<WorkspaceSettings> = {};
    for (const key of Object.keys(before) as (keyof WorkspaceSettings)[]) {
      after[key] = workspace[key] as never;
    }
    await audit(
      actor.id,
      "workspace.updated",
      "workspace",
      workspaceId,
      `Updated workspace settings: ${changed.join(", ")}`,
      { before, after },
    );
    return c.json({ workspace });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/pipelines/:id", async (c) => {
  try {
    const { user: actor } = await requireWorkspace(c);
    const pipeline = await prisma.pipeline.findUnique({
      where: { id: c.req.param("id") },
      include: { stages: true },
    });
    if (!pipeline) return jsonError(c, 404, "That pipeline could not be found.");
    const body = await c.req.json().catch(() => ({}));
    if (!Array.isArray(body.stages)) return jsonError(c, 400, "Provide the pipeline stages.");
    const names = new Set<string>();
    for (const stage of body.stages) {
      const name = requiredString(stage.name, "Stage name", 80);
      if (names.has(name)) return jsonError(c, 400, "Stage names must be unique.");
      names.add(name);
      const probability = Number(stage.probability);
      if (!Number.isFinite(probability) || probability < 0 || probability > 100) {
        return jsonError(c, 400, "Stage probabilities must be between 0 and 100.");
      }
    }
    await prisma.$transaction(async (tx) => {
      let order = 1;
      for (const stage of body.stages) {
        const probability = Math.round(Number(stage.probability));
        if (stage.id && pipeline.stages.some((item) => item.id === stage.id)) {
          await tx.pipelineStage.update({
            where: { id: String(stage.id) },
            data: { name: String(stage.name).trim(), probability, order },
          });
        } else {
          await tx.pipelineStage.create({
            data: {
              pipelineId: pipeline.id,
              name: String(stage.name).trim(),
              probability,
              order,
              isClosedWon: Boolean(stage.isClosedWon),
              isClosedLost: Boolean(stage.isClosedLost),
            },
          });
        }
        order += 1;
      }
    });
    const updated = await prisma.pipeline.findUnique({
      where: { id: pipeline.id },
      include: { stages: { orderBy: { order: "asc" } } },
    });
    await audit(actor.id, "pipeline.updated", "pipeline", pipeline.id, `Updated stages for ${pipeline.name}`);
    return c.json({ pipeline: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export { isAdminRole };
export default settings;
