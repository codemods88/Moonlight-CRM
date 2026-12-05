import { Hono } from "hono";
import type { Prisma } from "@prisma/client";
import {
  clearPasswordResetLink,
  issuePasswordResetLink,
  resetPasswordWithToken,
  ResetTokenError,
} from "../lib/auth";
import { prisma } from "../lib/prisma";
import { handleRouteError, isAdminRole, jsonError, requireUser, requireWorkspace } from "../lib/http";
import { audit } from "../services/recordWrite";

const account = new Hono();

function appOrigin() {
  // Never derive a reset URL from an untrusted request header.
  return (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}

/** Copies every record owned by a member to a safe owner before deletion. */
async function transferOwnedRecords(tx: Prisma.TransactionClient, fromId: string, toId: string) {
  await Promise.all([
    tx.company.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.contact.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.deal.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.ticket.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.task.updateMany({ where: { assigneeId: fromId }, data: { assigneeId: toId } }),
    tx.activity.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.conversation.updateMany({ where: { assigneeId: fromId }, data: { assigneeId: toId } }),
    tx.sequence.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.emailTemplate.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.import.updateMany({ where: { importedById: fromId }, data: { importedById: toId } }),
    tx.savedView.updateMany({ where: { ownerId: fromId }, data: { ownerId: toId } }),
    tx.activityComment.updateMany({ where: { authorId: fromId }, data: { authorId: toId } }),
  ]);
}

/** Lists the signed-in member's own sessions without exposing session tokens. */
account.get("/account/sessions", async (c) => {
  try {
    const { user, sessionId } = await requireUser(c);
    const rows = await prisma.session.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        lastActiveAt: true,
        expiresAt: true,
      },
    });
    return c.json({
      sessions: rows.map((row) => ({ ...row, current: row.id === sessionId })),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.delete("/account/sessions/:id", async (c) => {
  try {
    const { user, sessionId } = await requireUser(c);
    const target = c.req.param("id");
    if (target === sessionId) return jsonError(c, 400, "Use sign out to end the current session.");
    const result = await prisma.session.deleteMany({ where: { id: target, userId: user.id } });
    if (!result.count) return jsonError(c, 404, "That session could not be found.");
    await audit(user.id, "auth.session_revoked", "user", user.id, "Revoked a signed-in session", {
      sessionId: target,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.post("/account/sessions/revoke-others", async (c) => {
  try {
    const { user, sessionId } = await requireUser(c);
    const result = await prisma.session.deleteMany({
      where: { userId: user.id, id: { not: sessionId } },
    });
    await audit(user.id, "auth.sessions_revoked", "user", user.id, "Revoked all other sessions", {
      sessions: result.count,
    });
    return c.json({ ok: true, revoked: result.count });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.get("/account/profile", async (c) => {
  try {
    const { user } = await requireUser(c);
    return c.json({ user: { id: user.id, emailSignature: user.emailSignature } });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.patch("/account/profile", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    if (!("emailSignature" in body)) {
      return jsonError(c, 400, "Nothing to update.");
    }
    const signature =
      body.emailSignature === null || body.emailSignature === ""
        ? null
        : String(body.emailSignature).slice(0, 1000);
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { emailSignature: signature },
      select: { id: true, emailSignature: true },
    });
    await audit(user.id, "user.signature_updated", "user", user.id, "Updated personal email signature");
    return c.json({ user: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.post("/account/reset-link/:id", async (c) => {
  try {
    const { user: actor, workspaceId } = await requireWorkspace(c);
    if (!isAdminRole(actor.role)) {
      return jsonError(c, 403, "Only an admin can issue a password reset link.");
    }
    const target = await prisma.user.findUnique({ where: { id: c.req.param("id") } });
    if (!target || target.workspaceId !== workspaceId) return jsonError(c, 404, "That user could not be found.");
    if (target.disabledAt) return jsonError(c, 400, "This account is suspended. Re-enable it before issuing a reset link.");
    if (target.role !== "member" && actor.role !== "super_admin") {
      return jsonError(c, 403, "Only a Super Admin can issue a reset link for an administrator.");
    }

    const origin = appOrigin();
    await clearPasswordResetLink(target.id);
    const reset = await issuePasswordResetLink(target.id);

    await audit(actor.id, "user.reset_link_issued", "user", target.id, `Issued a password reset link for ${target.name}`, {
      targetEmail: target.email,
    });
    await audit(target.id, "auth.password_reset_requested", "user", target.id, `Password reset link issued for ${target.email}`, {
      email: target.email,
    });

    return c.json({
      email: target.email,
      token: reset.token,
      url: `${origin}/reset-password?token=${encodeURIComponent(reset.token)}`,
      expiresAt: new Date(reset.expiresAt).toISOString(),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

account.post("/account/reset-password", async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const token = typeof body.token === "string" ? body.token : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    if (!token) return jsonError(c, 400, "This reset link is invalid or has expired.");
    if (newPassword.length < 12 || newPassword.length > 128) {
      return jsonError(c, 400, "Use a password between 12 and 128 characters.");
    }
    try {
      await resetPasswordWithToken(token, newPassword);
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof ResetTokenError) {
        return jsonError(c, 400, error.message);
      }
      throw error;
    }
  } catch (error) {
    return handleRouteError(c, error);
  }
});

/** Deletes the signed-in member's own account after moving their records to a Super Admin. */
account.delete("/account", async (c) => {
  try {
    const { user } = await requireUser(c);
    const body = await c.req.json().catch(() => ({}));
    const confirmEmail = typeof body.confirmEmail === "string" ? body.confirmEmail.trim().toLowerCase() : "";
    if (confirmEmail !== user.email.toLowerCase()) {
      return jsonError(c, 400, "Type your email address to confirm account deletion.");
    }
    if (user.role === "super_admin") {
      return jsonError(c, 400, "Super Admin accounts cannot be deleted from the profile page.");
    }

    const fallback = await prisma.user.findFirst({
      where: { role: "super_admin", id: { not: user.id } },
      orderBy: { createdAt: "asc" },
    });
    if (!fallback) return jsonError(c, 400, "An administrator must exist before this account can be deleted.");

    await prisma.$transaction(async (tx) => {
      await transferOwnedRecords(tx, user.id, fallback.id);
      await tx.apiKey.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.serviceAccount.deleteMany({ where: { createdById: user.id } });
      await tx.notification.deleteMany({ where: { userId: user.id } });
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.account.deleteMany({ where: { userId: user.id } });
      await tx.user.delete({ where: { id: user.id } });
    });

    await audit(null, "user.self_deleted", "user", user.id, `Account deleted: ${user.email}`, {
      email: user.email,
      transferredTo: fallback.id,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export { transferOwnedRecords };
export default account;
