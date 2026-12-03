import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, isAdminRole, jsonError, requireAdmin, requireUser } from "../lib/http";
import { audit } from "../services/recordWrite";
import { seedDatabase } from "../seed";
import { optionalString, requiredString } from "../lib/validate";

const settings = new Hono();

settings.get("/settings", async (c) => {
  try {
    await requireUser(c);
    const [users, teams, pipelines, contacts, companies, deals, tickets, seedDate, seedVersion] = await Promise.all([
      prisma.user.findMany({
        include: { team: { select: { id: true, name: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.team.findMany({ orderBy: { name: "asc" } }),
      prisma.pipeline.findMany({ include: { stages: { orderBy: { order: "asc" } } }, orderBy: { name: "asc" } }),
      prisma.contact.count({ where: { deletedAt: null } }),
      prisma.company.count({ where: { deletedAt: null } }),
      prisma.deal.count({ where: { deletedAt: null } }),
      prisma.ticket.count({ where: { deletedAt: null } }),
      prisma.appSetting.findUnique({ where: { key: "seed.date" } }),
      prisma.appSetting.findUnique({ where: { key: "seed.version" } }),
    ]);
    const auditLogs = await prisma.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      include: { actor: { select: { id: true, name: true } } },
    });
    return c.json({
      users: users.map((user) => ({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        role: user.role,
        jobTitle: user.jobTitle,
        team: user.team,
        lastActiveAt: user.lastActiveAt,
      })),
      teams,
      pipelines,
      counts: { contacts, companies, deals, tickets },
      auditLogs,
      demo: {
        description: "This portal is filled with fictional sample data for Brightwave Solar.",
        seedDate: seedDate?.value ?? null,
        seedVersion: seedVersion?.value ?? null,
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/users/:id", async (c) => {
  try {
    const { user: actor } = await requireAdmin(c);
    const target = await prisma.user.findUnique({ where: { id: c.req.param("id") } });
    if (!target) return jsonError(c, 404, "That user could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const data: { role?: string; jobTitle?: string | null; teamId?: string | null } = {};

    if (body.role !== undefined) {
      const role = requiredString(body.role, "Role", 40);
      if (!["super_admin", "admin", "member"].includes(role)) return jsonError(c, 400, "Choose a valid role.");
      if (role === "super_admin" && actor.role !== "super_admin") {
        return jsonError(c, 403, "Only a Super Admin can grant Super Admin access.");
      }
      if (target.role === "super_admin" && role !== "super_admin") {
        const admins = await prisma.user.count({ where: { role: "super_admin" } });
        if (admins <= 1) return jsonError(c, 400, "At least one Super Admin must remain.");
      }
      data.role = role;
    }
    if (body.jobTitle !== undefined) data.jobTitle = optionalString(body.jobTitle, "Job title", 120);
    if (body.teamId !== undefined) {
      if (body.teamId === null || body.teamId === "") {
        data.teamId = null;
      } else {
        const team = await prisma.team.findUnique({ where: { id: String(body.teamId) } });
        if (!team) return jsonError(c, 400, "That team no longer exists.");
        data.teamId = team.id;
      }
    }
    const updated = await prisma.user.update({
      where: { id: target.id },
      data,
      include: { team: { select: { id: true, name: true } } },
    });
    await audit(actor.id, "user.updated", "user", target.id, `Updated access for ${target.name}`);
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
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

settings.patch("/settings/pipelines/:id", async (c) => {
  try {
    const { user: actor } = await requireAdmin(c);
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

settings.post("/settings/reset-demo", async (c) => {
  try {
    const { user: actor } = await requireAdmin(c);
    const result = await seedDatabase({ reset: true });
    await audit(actor.id, "demo.reset", "portal", null, "Reset demo data");
    return c.json({ ok: true, ...result });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export { isAdminRole };
export default settings;
