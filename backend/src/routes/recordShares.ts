import { Hono } from "hono";
import { currentWorkspaceScope, prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireWorkspace } from "../lib/http";
import { hasPermission } from "../lib/permissions";
import { audit } from "../services/recordWrite";

const recordShares = new Hono();

const RESOURCE_MODEL = {
  contact: "contact",
  company: "company",
  deal: "deal",
  ticket: "ticket",
} as const;
type ResourceType = keyof typeof RESOURCE_MODEL;

function resourceType(value: string): ResourceType | null {
  return value in RESOURCE_MODEL ? (value as ResourceType) : null;
}

async function findRecord(type: ResourceType, id: string) {
  return (prisma[RESOURCE_MODEL[type]] as typeof prisma.contact).findFirst({
    where: { id },
    select: { id: true, ownerId: true },
  });
}

function canWriteRecord(type: ResourceType, id: string, ownerId: string | null): boolean {
  const scope = currentWorkspaceScope();
  if (!scope) return false;
  if (!scope.visibleOwnerIds) return true;
  if (ownerId && scope.visibleOwnerIds.includes(ownerId)) return true;
  return Boolean(scope.sharedWriteIds?.[type]?.includes(id));
}

recordShares.get("/records/:type/:id/shares", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const type = resourceType(c.req.param("type"));
    if (!type) return jsonError(c, 404, "That record type is not supported.");
    const id = c.req.param("id");
    if (!(await findRecord(type, id))) return jsonError(c, 404, "That record could not be found.");
    const shares = await prisma.recordShare.findMany({
      where: { resourceType: type, resourceId: id },
      orderBy: { createdAt: "desc" },
    });
    const userIds = shares.map((share) => share.userId).filter((value): value is string => Boolean(value));
    const teamIds = shares.map((share) => share.teamId).filter((value): value is string => Boolean(value));
    const [users, teams] = await Promise.all([
      userIds.length
        ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
        : Promise.resolve([]),
      teamIds.length
        ? prisma.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const userMap = new Map(users.map((row) => [row.id, row]));
    const teamMap = new Map(teams.map((row) => [row.id, row]));
    return c.json({
      shares: shares.map((share) => ({
        ...share,
        user: share.userId ? userMap.get(share.userId) ?? null : null,
        team: share.teamId ? teamMap.get(share.teamId) ?? null : null,
      })),
      canShare: hasPermission(user, "records.share"),
      currentUserId: user.id,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

recordShares.post("/records/:type/:id/shares", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const type = resourceType(c.req.param("type"));
    if (!type) return jsonError(c, 404, "That record type is not supported.");
    const id = c.req.param("id");
    const record = await findRecord(type, id);
    if (!record) return jsonError(c, 404, "That record could not be found.");

    const body = await c.req.json().catch(() => ({}));
    const userId = typeof body.userId === "string" ? body.userId : null;
    const teamId = typeof body.teamId === "string" ? body.teamId : null;
    const level = body.level === "write" ? "write" : "read";
    // A read-only share recipient must not be able to widen access by
    // re-sharing the record, even at read level.
    if (!canWriteRecord(type, id, record.ownerId)) {
      return jsonError(c, 403, "You need write access to share this record.");
    }
    if (Boolean(userId) === Boolean(teamId)) {
      return jsonError(c, 400, "Choose one user or one team to share with.");
    }
    if (userId === user.id) return jsonError(c, 400, "You already have access to this record.");
    if (userId) {
      const target = await prisma.user.findFirst({
        where: { id: userId, disabledAt: null },
        select: { id: true },
      });
      if (!target) return jsonError(c, 400, "That user could not be found.");
    }
    if (teamId) {
      const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
      if (!team) return jsonError(c, 400, "That team could not be found.");
    }

    const existing = await prisma.recordShare.findFirst({
      where: { resourceType: type, resourceId: id, userId, teamId },
    });
    if (existing) {
      if (existing.level === level) {
        return jsonError(c, 409, "That record is already shared at this level.");
      }
      const share = await prisma.recordShare.update({
        where: { id: existing.id },
        data: { level, createdById: user.id },
      });
      await audit(user.id, "record.shared", type, id, `Updated a ${type} share`, {
        userId,
        teamId,
        level,
      });
      return c.json({ share }, 200);
    }

    const share = await prisma.recordShare.create({
      data: {
        workspaceId: user.workspaceId!,
        resourceType: type,
        resourceId: id,
        userId,
        teamId,
        level,
        createdById: user.id,
      },
    });
    await audit(user.id, "record.shared", type, id, `Shared ${type} with ${userId ? "a user" : "a team"}`, {
      userId,
      teamId,
      level,
    });
    return c.json({ share }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

recordShares.delete("/records/:type/:id/shares/:shareId", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const type = resourceType(c.req.param("type"));
    if (!type) return jsonError(c, 404, "That record type is not supported.");
    const id = c.req.param("id");
    const record = await findRecord(type, id);
    if (!record) return jsonError(c, 404, "That record could not be found.");
    if (!canWriteRecord(type, id, record.ownerId)) {
      return jsonError(c, 403, "You need write access to revoke a share on this record.");
    }
    const share = await prisma.recordShare.findFirst({
      where: { id: c.req.param("shareId"), resourceType: type, resourceId: id },
    });
    if (!share) return jsonError(c, 404, "That share could not be found.");
    await prisma.recordShare.delete({ where: { id: share.id } });
    await audit(user.id, "record.share_revoked", type, c.req.param("id"), "Revoked a record share", {
      userId: share.userId,
      teamId: share.teamId,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default recordShares;
