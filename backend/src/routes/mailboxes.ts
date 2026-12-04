import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, jsonError, requireSuperAdmin, requireUser, requireWorkspace } from "../lib/http";
import { encryptMailboxPassword } from "../lib/mailboxCrypto";
import { parseMailboxInput, serializeMailbox } from "../lib/mailboxValidation";
import { testImapConnection, testSmtpConnection } from "../lib/mailClient";
import { listAccessibleMailboxes, normalizeMailboxAccessLevel, requireMailboxAccess } from "../lib/mailboxAccess";
import { syncMailbox } from "../services/mailboxSync";
import { audit } from "../services/recordWrite";

const mailboxes = new Hono();

function connectionError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Connection failed.";
  return message.replace(/pass(word)?[=:]\s*\S+/gi, "password=[redacted]").slice(0, 300);
}

mailboxes.get("/mailboxes", async (c) => {
  try {
    const { workspaceId } = await requireSuperAdmin(c);
    const [rows, workspace] = await Promise.all([
      prisma.mailbox.findMany({
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        include: {
          access: {
            include: { user: { select: { id: true, name: true, email: true, role: true } } },
            orderBy: { createdAt: "asc" },
          },
        },
      }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { mailboxSendMode: true } }),
    ]);
    return c.json({
      mailboxes: rows.map((row) => ({
        ...serializeMailbox(row),
        access: row.access.map((entry) => ({
          userId: entry.userId,
          accessLevel: entry.accessLevel,
          user: entry.user,
        })),
      })),
      sendMode: workspace?.mailboxSendMode ?? "approval",
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.patch("/mailboxes/settings", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    const sendMode = String(body.sendMode ?? "");
    if (!["approval", "automatic"].includes(sendMode)) {
      return jsonError(c, 400, "Choose approval or automatic sending.");
    }
    await prisma.workspace.update({ where: { id: workspaceId }, data: { mailboxSendMode: sendMode } });
    await audit(user.id, "mailbox.settings_updated", "workspace", workspaceId, `Mailbox sending set to ${sendMode}`, {
      sendMode,
    });
    return c.json({ sendMode });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.post("/mailboxes", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const input = parseMailboxInput(await c.req.json().catch(() => ({})), true);
    const count = await prisma.mailbox.count();
    const isDefault = input.isDefault || count === 0;
    if (isDefault) {
      await prisma.mailbox.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
    }
    const row = await prisma.mailbox.create({
      data: {
        workspaceId,
        name: input.name,
        email: input.email,
        fromName: input.fromName,
        replyTo: input.replyTo,
        username: input.username,
        passwordCiphertext: encryptMailboxPassword(input.password ?? ""),
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        smtpSecure: input.smtpSecure,
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
        folder: input.folder,
        enabled: input.enabled,
        isDefault,
        syncEnabled: input.syncEnabled,
        ignoreAutoReplies: input.ignoreAutoReplies,
        createdById: user.id,
      },
    });
    await audit(user.id, "mailbox.created", "mailbox", row.id, `Configured mailbox ${row.email}`, {
      email: row.email,
      smtpHost: row.smtpHost,
      imapHost: row.imapHost,
    });
    return c.json({ mailbox: serializeMailbox(row) }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.patch("/mailboxes/:id", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const existing = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That mailbox could not be found.");
    const input = parseMailboxInput(await c.req.json().catch(() => ({})), false);
    const isDefault = input.isDefault;
    if (isDefault) {
      await prisma.mailbox.updateMany({ where: { isDefault: true, id: { not: existing.id } }, data: { isDefault: false } });
    }
    const row = await prisma.mailbox.update({
      where: { id: existing.id },
      data: {
        name: input.name,
        email: input.email,
        fromName: input.fromName,
        replyTo: input.replyTo,
        username: input.username,
        ...(input.password !== undefined ? { passwordCiphertext: encryptMailboxPassword(input.password) } : {}),
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        smtpSecure: input.smtpSecure,
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecure: input.imapSecure,
        folder: input.folder,
        enabled: input.enabled,
        isDefault,
        syncEnabled: input.syncEnabled,
        ignoreAutoReplies: input.ignoreAutoReplies,
      },
    });
    await audit(user.id, "mailbox.updated", "mailbox", row.id, `Updated mailbox ${row.email}`, {
      email: row.email,
      smtpHost: row.smtpHost,
      imapHost: row.imapHost,
    });
    return c.json({ mailbox: serializeMailbox(row) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.delete("/mailboxes/:id", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const existing = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That mailbox could not be found.");
    await prisma.mailbox.delete({ where: { id: existing.id } });
    if (existing.isDefault) {
      const next = await prisma.mailbox.findFirst({ where: { enabled: true }, orderBy: { createdAt: "asc" } });
      if (next) await prisma.mailbox.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    await audit(user.id, "mailbox.deleted", "mailbox", existing.id, `Removed mailbox ${existing.email}`, {
      email: existing.email,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.post("/mailboxes/:id/test", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const result: { smtp: boolean; imap: boolean } = { smtp: false, imap: false };
    try {
      await testSmtpConnection(mailbox);
      result.smtp = true;
    } catch (error) {
      return jsonError(c, 400, `SMTP: ${connectionError(error)}`);
    }
    try {
      await testImapConnection(mailbox);
      result.imap = true;
    } catch (error) {
      return jsonError(c, 400, `IMAP: ${connectionError(error)}`);
    }
    await audit(user.id, "mailbox.tested", "mailbox", mailbox.id, `Tested mailbox ${mailbox.email}`, {
      email: mailbox.email,
    });
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.post("/mailboxes/:id/sync", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const result = await syncMailbox(mailbox.id);
    await audit(user.id, "mailbox.synced", "mailbox", mailbox.id, `Synced mailbox ${mailbox.email}`, result);
    return c.json(result);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/available", async (c) => {
  try {
    const { user, workspaceId } = await requireWorkspace(c);
    const [rows, workspace] = await Promise.all([
      listAccessibleMailboxes(user),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { mailboxSendMode: true } }),
    ]);
    return c.json({ mailboxes: rows, sendMode: workspace?.mailboxSendMode ?? "approval" });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/:id/access", async (c) => {
  try {
    await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const [users, access] = await Promise.all([
      prisma.user.findMany({
        where: { role: { not: "super_admin" }, disabledAt: null },
        orderBy: [{ name: "asc" }, { email: "asc" }],
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          team: { select: { id: true, name: true } },
        },
      }),
      prisma.mailboxAccess.findMany({
        where: { mailboxId: mailbox.id },
        select: { userId: true, accessLevel: true },
      }),
    ]);
    const levels = new Map(access.map((entry) => [entry.userId, entry.accessLevel]));
    return c.json({
      mailbox: { id: mailbox.id, name: mailbox.name, email: mailbox.email },
      users: users.map((user) => ({
        ...user,
        accessLevel: levels.get(user.id) ?? null,
      })),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.put("/mailboxes/:id/access", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const requested = Array.isArray(body.access)
      ? (body.access as { userId?: unknown; accessLevel?: unknown }[])
      : [];
    const seen = new Set<string>();
    const rows = requested
      .map((entry) => ({
        userId: String(entry.userId ?? ""),
        accessLevel: normalizeMailboxAccessLevel(entry.accessLevel),
      }))
      .filter((entry) => {
        if (!entry.userId || seen.has(entry.userId)) return false;
        seen.add(entry.userId);
        return true;
      });
    const validUsers = await prisma.user.findMany({
      where: { id: { in: rows.map((row) => row.userId) }, role: { not: "super_admin" }, disabledAt: null },
      select: { id: true },
    });
    const validIds = new Set(validUsers.map((user) => user.id));
    if (rows.some((row) => !validIds.has(row.userId))) {
      return jsonError(c, 400, "One or more selected users are not active workspace members.");
    }
    await prisma.$transaction(async (tx) => {
      await tx.mailboxAccess.deleteMany({ where: { mailboxId: mailbox.id } });
      if (rows.length) {
        await tx.mailboxAccess.createMany({
          data: rows.map((row) => ({
            workspaceId,
            mailboxId: mailbox.id,
            userId: row.userId,
            accessLevel: row.accessLevel,
            grantedById: user.id,
          })),
        });
      }
    });
    await audit(user.id, "mailbox.access_updated", "mailbox", mailbox.id, `Updated access for ${mailbox.email}`, {
      users: rows.map((row) => ({ userId: row.userId, accessLevel: row.accessLevel })),
    });
    return c.json({ ok: true, count: rows.length });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/attachments/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const attachment = await prisma.mailboxAttachment.findUnique({
      where: { id: c.req.param("id") },
      include: { message: { select: { conversation: { select: { mailboxId: true } } } } },
    });
    if (!attachment) return jsonError(c, 404, "That attachment could not be found.");
    const mailboxId = attachment.message.conversation.mailboxId;
    if (mailboxId) await requireMailboxAccess(user, mailboxId, "view");
    const filename = attachment.filename.replace(/["\\\r\n]/g, "_");
    return new Response(attachment.content, {
      headers: {
        "Content-Type": attachment.contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default mailboxes;
