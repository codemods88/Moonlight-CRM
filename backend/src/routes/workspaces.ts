import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { prisma, prismaUnscoped, runWithWorkspace } from "../lib/prisma";
import { handleRouteError, isAdminRole, jsonError, requireAdmin, requireUser, requireWorkspace } from "../lib/http";
import { audit } from "../services/recordWrite";
import { requiredString, optionalString } from "../lib/validate";

const workspaces = new Hono();

const DEFAULT_STAGES = [
  { name: "New", probability: 10, order: 1 },
  { name: "Qualified", probability: 30, order: 2 },
  { name: "Proposal", probability: 60, order: 3 },
  { name: "Negotiation", probability: 80, order: 4 },
  { name: "Closed won", probability: 100, order: 5, isClosedWon: true },
  { name: "Closed lost", probability: 0, order: 6, isClosedLost: true },
];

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
      where: { token: c.req.param("token") },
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
  try {
    const { user } = await requireUser(c);
    if (user.workspaceId) return jsonError(c, 409, "You already belong to a workspace.");
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Workspace name", 80);
    const slug = await uniqueSlug(name);
    const workspace = await prismaUnscoped.workspace.create({ data: { name, slug } });
    await runWithWorkspace(workspace.id, async () => {
      await prisma.pipeline.create({
        data: {
          name: "Sales pipeline",
          objectType: "deal",
          isDefault: true,
          stages: { create: DEFAULT_STAGES },
        },
      });
      await audit(user.id, "workspace.created", "workspace", workspace.id, `Created workspace ${workspace.name}`);
    });
    await prismaUnscoped.user.update({ where: { id: user.id }, data: { workspaceId: workspace.id, role: "super_admin" } });
    return c.json({ workspace }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.post("/workspaces/accept", async (c) => {
  try {
    const { user } = await requireUser(c);
    if (user.workspaceId) return jsonError(c, 409, "You already belong to a workspace.");
    const body = await c.req.json().catch(() => ({}));
    const token = requiredString(body.token, "Invitation", 200);
    const invite = await prismaUnscoped.workspaceInvite.findUnique({ where: { token } });
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      return jsonError(c, 404, "This invitation is invalid or has expired.");
    }
    if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
      return jsonError(c, 403, "This invitation was issued to a different email address.");
    }
    await prismaUnscoped.$transaction([
      prismaUnscoped.workspaceInvite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } }),
      prismaUnscoped.user.update({ where: { id: user.id }, data: { workspaceId: invite.workspaceId, role: invite.role } }),
    ]);
    await runWithWorkspace(invite.workspaceId, async () => {
      await audit(user.id, "workspace.joined", "workspace", invite.workspaceId, `Joined workspace via invitation (${user.email})`);
    });
    return c.json({ ok: true, workspaceId: invite.workspaceId });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.get("/workspaces/invites", async (c) => {
  try {
    await requireAdmin(c);
    const invites = await prisma.workspaceInvite.findMany({
      where: { acceptedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return c.json({ invites });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.post("/workspaces/invites", async (c) => {
  try {
    const { user } = await requireAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const email = requiredString(body.email, "Email", 200).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonError(c, 400, "Enter a valid email address.");
    const role = optionalString(body.role, "Role", 20) ?? "member";
    if (!["member", "admin"].includes(role)) return jsonError(c, 400, "Choose a valid role.");
    if (role === "admin" && !isAdminRole(user.role)) return jsonError(c, 403, "Only an admin can invite another admin.");
    const token = randomUUID().replace(/-/g, "");
    const invite = await prisma.workspaceInvite.create({
      data: {
        workspaceId: user.workspaceId!,
        email,
        role,
        token,
        invitedById: user.id,
        expiresAt: new Date(Date.now() + 7 * 86400000),
      },
    });
    await audit(user.id, "workspace.invited", "user", null, `Invited ${email} as ${role}`, { email, role });
    return c.json({ invite, url: `${origin(c)}/signup?invite=${token}` }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

workspaces.delete("/workspaces/invites/:id", async (c) => {
  try {
    const { user } = await requireAdmin(c);
    const invite = await prisma.workspaceInvite.findUnique({ where: { id: c.req.param("id") } });
    if (!invite || invite.acceptedAt) return jsonError(c, 404, "That invitation could not be found.");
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
