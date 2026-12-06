import crypto from "node:crypto";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { prisma } from "../lib/prisma";
import { HttpError, handleRouteError, jsonError, requireSuperAdmin, requireUser, requireWorkspace } from "../lib/http";
import { decryptMailboxSecret, encryptMailboxSecret } from "../lib/mailboxCrypto";
import { parseMailboxInput, serializeMailbox } from "../lib/mailboxValidation";
import { testImapConnection, testSmtpConnection } from "../lib/mailClient";
import {
  applyDefaultMailboxAccess,
  listAccessibleMailboxes,
  normalizeMailboxAccessLevel,
  requireMailboxAccess,
  MAILBOX_ACCESS_LEVELS,
} from "../lib/mailboxAccess";
import { syncMailbox } from "../services/mailboxSync";
import { audit, } from "../services/recordWrite";
import { checkDeliverability } from "../lib/deliverability";
import {
  OAUTH_FLOW_COOKIE,
  appOrigin,
  authorizationUrl,
  createPkcePair,
  exchangeAuthorizationCode,
  getOAuthApp,
  normalizeOAuthProvider,
  oauthRedirectUri,
  providerOptions,
  revokeOAuthToken,
  signOAuthFlow,
  signOAuthState,
  verifyOAuthFlow,
  verifyOAuthState,
} from "../lib/mailboxOAuth";
import {
  attachmentDownloadToken,
  attachmentStorageBackend,
  readAttachmentBytes,
  verifyAttachmentDownloadToken,
} from "../services/attachmentStore";
import { removeSuppression } from "../services/mailboxPolicy";
import { entitlementGuard, requireEntitlement } from "../services/entitlements";

const mailboxes = new Hono();

const MAIL_OPERATION_INPUT_KEYS = [
  "routingStrategy",
  "routingTeamId",
  "slaFirstResponseMinutes",
  "slaNextResponseMinutes",
  "maxPerHour",
  "maxPerDay",
  "businessHours",
  "timezone",
  "spamThreshold",
  "spamBlocklist",
] as const;

function hasMailOperationInput(body: Record<string, unknown>): boolean {
  return MAIL_OPERATION_INPUT_KEYS.some((key) => body[key] !== undefined);
}

type BusinessHoursSettings = { days: number[]; start: string; end: string };

function storedBusinessHours(value: string | null): BusinessHoursSettings | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as BusinessHoursSettings;
  } catch {
    return null;
  }
}

function validTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return value;
  } catch {
    throw new HttpError(400, "Enter a valid IANA timezone, such as Europe/London.");
  }
}

/** Business hours are stored as JSON and validated here so the mailbox form can
 * carry them without widening the shared mailbox input parser. */
function businessSettings(
  body: Record<string, unknown>,
  existing?: { timezone: string; businessHours: string | null },
): { timezone: string; businessHours: string | null } {
  const timezone =
    body.timezone === undefined
      ? existing?.timezone ?? "UTC"
      : validTimezone(String(body.timezone ?? "").trim() || "UTC");
  let raw: unknown =
    body.businessHours === undefined ? existing?.businessHours ?? null : body.businessHours;
  if (typeof raw === "string") {
    if (!raw.trim()) raw = null;
    else {
      try {
        raw = JSON.parse(raw) as unknown;
      } catch {
        throw new HttpError(400, "Business hours must be valid JSON.");
      }
    }
  }
  if (raw === null || raw === undefined) return { timezone, businessHours: null };
  if (typeof raw !== "object") throw new HttpError(400, "Business hours must be an object.");
  const value = raw as Record<string, unknown>;
  const days = Array.isArray(value.days)
    ? [...new Set(value.days.map(Number))].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    : [];
  const start = String(value.start ?? "");
  const end = String(value.end ?? "");
  if (!days.length) throw new HttpError(400, "Choose at least one business day.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) {
    throw new HttpError(400, "Business hours must use HH:MM in 24-hour time.");
  }
  if (end <= start) throw new HttpError(400, "Business hours must end after they start.");
  return { timezone, businessHours: JSON.stringify({ days: days.sort(), start, end }) };
}

function serializeWithHours(
  row: Parameters<typeof serializeMailbox>[0] & { timezone: string; businessHours: string | null },
) {
  return {
    ...serializeMailbox(row),
    timezone: row.timezone,
    businessHours: storedBusinessHours(row.businessHours),
  };
}

function connectionError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Connection failed.";
  return message.replace(/pass(word)?[=:]\s*\S+/gi, "password=[redacted]").slice(0, 300);
}

mailboxes.get("/mailboxes", async (c) => {
  try {
    const { workspaceId } = await requireSuperAdmin(c);
    const [rows, workspace, teams] = await Promise.all([
      prisma.mailbox.findMany({
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        include: {
          access: {
            include: { user: { select: { id: true, name: true, email: true, role: true } } },
            orderBy: { createdAt: "asc" },
          },
          teamAccess: {
            include: { team: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
          },
        },
      }),
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: {
          mailboxSendMode: true,
          mailboxDefaultAccessLevel: true,
          mailboxRetentionDays: true,
          mailboxDlpRules: true,
        },
      }),
      prisma.team.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
    return c.json({
      mailboxes: rows.map((row) => ({
        ...serializeWithHours(row),
        access: row.access.map((entry) => ({
          userId: entry.userId,
          accessLevel: entry.accessLevel,
          expiresAt: entry.expiresAt,
          muteNotifications: entry.muteNotifications,
          user: entry.user,
        })),
        teamAccess: row.teamAccess.map((entry) => ({
          teamId: entry.teamId,
          accessLevel: entry.accessLevel,
          expiresAt: entry.expiresAt,
          team: entry.team,
        })),
      })),
      sendMode: workspace?.mailboxSendMode ?? "approval",
      defaultAccessLevel: workspace?.mailboxDefaultAccessLevel ?? "none",
      retentionDays: workspace?.mailboxRetentionDays ?? null,
      dlpRules: workspace?.mailboxDlpRules ? (JSON.parse(workspace.mailboxDlpRules) as unknown) : [],
      teams,
      oauthProviders: providerOptions(),
      storage: attachmentStorageBackend(),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.patch("/mailboxes/settings", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    if (
      body.defaultAccessLevel !== undefined ||
      body.retentionDays !== undefined ||
      body.dlpRules !== undefined
    ) {
      await requireEntitlement(c, "mail.operations");
    }
    const data: Record<string, unknown> = {};
    if (body.sendMode !== undefined) {
      const sendMode = String(body.sendMode ?? "");
      if (!["approval", "automatic"].includes(sendMode)) {
        return jsonError(c, 400, "Choose approval or automatic sending.");
      }
      data.mailboxSendMode = sendMode;
    }
    if (body.defaultAccessLevel !== undefined) {
      const level = String(body.defaultAccessLevel);
      if (level !== "none" && !MAILBOX_ACCESS_LEVELS.includes(level as never)) {
        return jsonError(c, 400, "Choose none, view, reply or manage as the default mailbox access.");
      }
      data.mailboxDefaultAccessLevel = level;
    }
    if (body.retentionDays !== undefined) {
      if (body.retentionDays === null || body.retentionDays === "") data.mailboxRetentionDays = null;
      else {
        const days = Number(body.retentionDays);
        if (!Number.isInteger(days) || days < 1 || days > 3650) {
          return jsonError(c, 400, "Retention must be between 1 and 3650 days.");
        }
        data.mailboxRetentionDays = days;
      }
    }
    if (body.dlpRules !== undefined) {
      if (!Array.isArray(body.dlpRules)) return jsonError(c, 400, "DLP rules must be a list.");
      const rules = body.dlpRules.slice(0, 20).map((entry: unknown) => {
        const rule = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        const label = String(rule.label ?? "").slice(0, 80).trim();
        const pattern = String(rule.pattern ?? "").slice(0, 300).trim();
        if (!label || !pattern) return null;
        try {
          new RegExp(pattern);
        } catch {
          return null;
        }
        return { label, pattern, action: rule.action === "block" ? "block" : "warn" };
      }).filter(Boolean);
      data.mailboxDlpRules = rules.length ? JSON.stringify(rules) : null;
    }
    if (!Object.keys(data).length) return jsonError(c, 400, "Nothing to update.");
    const workspace = await prisma.workspace.update({
      where: { id: workspaceId },
      data,
      select: {
        mailboxSendMode: true,
        mailboxDefaultAccessLevel: true,
        mailboxRetentionDays: true,
        mailboxDlpRules: true,
      },
    });
    await audit(user.id, "mailbox.settings_updated", "workspace", workspaceId, "Updated mailbox settings", data);
    return c.json({
      ok: true,
      sendMode: workspace.mailboxSendMode,
      defaultAccessLevel: workspace.mailboxDefaultAccessLevel,
      retentionDays: workspace.mailboxRetentionDays,
      dlpRules: workspace.mailboxDlpRules ? JSON.parse(workspace.mailboxDlpRules) : [],
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.post("/mailboxes", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const body = await c.req.json().catch(() => ({}));
    if (hasMailOperationInput(body)) await requireEntitlement(c, "mail.operations");
    const input = parseMailboxInput(body, true);
    const hours = businessSettings(body);
    const oauthProvider =
      input.authType === "oauth" && body.oauthProvider
        ? normalizeOAuthProvider(body.oauthProvider)
        : null;
    if (input.routingTeamId) {
      const team = await prisma.team.findFirst({ where: { id: input.routingTeamId }, select: { id: true } });
      if (!team) return jsonError(c, 400, "That routing team could not be found.");
    }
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
        passwordCiphertext: encryptMailboxSecret(input.password ?? ""),
        authType: input.authType,
        oauthProvider,
        signature: input.signature,
        aliases: input.aliases ? JSON.stringify(input.aliases) : null,
        sentFolder: input.sentFolder,
        draftsFolder: input.draftsFolder,
        syncSent: input.syncSent,
        syncDrafts: input.syncDrafts,
        syncReadState: input.syncReadState,
        maxPerHour: input.maxPerHour,
        maxPerDay: input.maxPerDay,
        backfillDays: input.backfillDays,
        spamThreshold: input.spamThreshold,
        spamBlocklist: input.spamBlocklist ? JSON.stringify(input.spamBlocklist) : null,
        timezone: hours.timezone,
        businessHours: hours.businessHours,
        routingStrategy: input.routingStrategy,
        routingTeamId: input.routingTeamId,
        slaFirstResponseMinutes: input.slaFirstResponseMinutes,
        slaNextResponseMinutes: input.slaNextResponseMinutes,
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
    const granted = await applyDefaultMailboxAccess(row.id, workspaceId);
    await audit(user.id, "mailbox.created", "mailbox", row.id, `Configured mailbox ${row.email}`, {
      email: row.email,
      smtpHost: row.smtpHost,
      imapHost: row.imapHost,
      authType: row.authType,
      defaultAccessGrants: granted,
    });
    return c.json({ mailbox: serializeWithHours(row) }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.patch("/mailboxes/:id", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const existing = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That mailbox could not be found.");
    const body = await c.req.json().catch(() => ({}));
    if (hasMailOperationInput(body)) await requireEntitlement(c, "mail.operations");
    const input = parseMailboxInput(body, false);
    const hours = businessSettings(body, existing);
    const oauthProvider =
      input.authType === "oauth" && body.oauthProvider
        ? normalizeOAuthProvider(body.oauthProvider)
        : input.authType === "oauth"
          ? existing.oauthProvider
          : null;
    if (input.routingTeamId) {
      const team = await prisma.team.findFirst({ where: { id: input.routingTeamId }, select: { id: true } });
      if (!team) return jsonError(c, 400, "That routing team could not be found.");
    }
    const isDefault = input.isDefault;
    if (isDefault) {
      await prisma.mailbox.updateMany({
        where: { isDefault: true, id: { not: existing.id } },
        data: { isDefault: false },
      });
    }
    // Partial API clients that do not manage spam policy must not silently
    // reset the mailbox to the default threshold or erase its blocklist.
    const spamThreshold =
      body.spamThreshold === undefined ? existing.spamThreshold : input.spamThreshold;
    const spamBlocklist =
      body.spamBlocklist === undefined
        ? existing.spamBlocklist
        : input.spamBlocklist
          ? JSON.stringify(input.spamBlocklist)
          : null;
    const row = await prisma.mailbox.update({
      where: { id: existing.id },
      data: {
        name: input.name,
        email: input.email,
        fromName: input.fromName,
        replyTo: input.replyTo,
        username: input.username,
        ...(input.password !== undefined ? { passwordCiphertext: encryptMailboxSecret(input.password) } : {}),
        authType: input.authType,
        oauthProvider,
        signature: input.signature,
        aliases: input.aliases ? JSON.stringify(input.aliases) : null,
        sentFolder: input.sentFolder,
        draftsFolder: input.draftsFolder,
        syncSent: input.syncSent,
        syncDrafts: input.syncDrafts,
        syncReadState: input.syncReadState,
        maxPerHour: input.maxPerHour,
        maxPerDay: input.maxPerDay,
        backfillDays: input.backfillDays,
        spamThreshold,
        spamBlocklist,
        timezone: hours.timezone,
        businessHours: hours.businessHours,
        routingStrategy: input.routingStrategy,
        routingTeamId: input.routingTeamId,
        slaFirstResponseMinutes: input.slaFirstResponseMinutes,
        slaNextResponseMinutes: input.slaNextResponseMinutes,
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
    return c.json({ mailbox: serializeWithHours(row) });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.delete("/mailboxes/:id", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const existing = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That mailbox could not be found.");
    // Deleting the mailbox would null the conversation FK and make this mail
    // visible to every workspace member. Require an explicit cleanup instead.
    const [conversations, outboxRows] = await Promise.all([
      prisma.conversation.count({ where: { mailboxId: existing.id } }),
      prisma.emailOutbox.count({ where: { mailboxId: existing.id } }),
    ]);
    if (conversations > 0) {
      return jsonError(
        c,
        409,
        `This mailbox still has ${conversations} conversation${conversations === 1 ? "" : "s"}. Export or delete that mail, or reassign it to another mailbox, before deleting the mailbox.`,
      );
    }
    if (outboxRows > 0) {
      return jsonError(
        c,
        409,
        `This mailbox still has ${outboxRows} outbox record${outboxRows === 1 ? "" : "s"}. Archive or discard that outgoing mail before deleting the mailbox.`,
      );
    }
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

mailboxes.post("/mailboxes/:id/deliverability", entitlementGuard("mail.operations"), async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const report = await checkDeliverability(mailbox.email);
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { deliverabilityReport: JSON.stringify(report), deliverabilityCheckedAt: new Date() },
    });
    await audit(user.id, "mailbox.deliverability_checked", "mailbox", mailbox.id, `Checked deliverability for ${mailbox.email}`, {
      domain: report.domain,
      spf: report.spf.ok,
      dmarc: report.dmarc.ok,
    });
    return c.json({ report });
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

mailboxes.get("/mailboxes/health", entitlementGuard("mail.operations"), async (c) => {
  try {
    await requireSuperAdmin(c);
    const rows = await prisma.mailbox.findMany({
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: {
        id: true,
        name: true,
        email: true,
        enabled: true,
        syncEnabled: true,
        lastSyncAt: true,
        lastSyncError: true,
        syncLockedAt: true,
        deliverabilityCheckedAt: true,
        deliverabilityReport: true,
        folders: { select: { name: true, kind: true, lastSyncAt: true, lastSyncError: true } },
        _count: { select: { conversations: true } },
      },
    });
    const health = await Promise.all(
      rows.map(async (row) => {
        const [queued, sending, failed, retryable, sentToday] = await Promise.all([
          prisma.emailOutbox.count({ where: { mailboxId: row.id, status: "queued" } }),
          prisma.emailOutbox.count({ where: { mailboxId: row.id, status: "sending" } }),
          prisma.emailOutbox.count({ where: { mailboxId: row.id, status: "failed" } }),
          prisma.emailOutbox.count({ where: { mailboxId: row.id, status: "failed", failureType: "retryable" } }),
          prisma.emailOutbox.count({
            where: { mailboxId: row.id, status: "sent", sentAt: { gte: new Date(Date.now() - 86_400_000) } },
          }),
        ]);
        const slaBreaches = await prisma.conversation.count({
          where: { mailboxId: row.id, status: "open", slaDueAt: { lt: new Date() }, slaNotifiedAt: null },
        });
        // A mailbox with inbound sync turned off is not stale.
        const staleSync = row.syncEnabled
          ? row.lastSyncAt
            ? Date.now() - row.lastSyncAt.getTime() > 60 * 60_000
            : true
          : false;
        return {
          id: row.id,
          name: row.name,
          email: row.email,
          enabled: row.enabled,
          lastSyncAt: row.lastSyncAt,
          lastSyncError: row.lastSyncError,
          syncLocked: Boolean(row.syncLockedAt),
          staleSync,
          conversations: row._count.conversations,
          outbox: { queued, sending, failed, retryable, sentToday },
          slaBreaches,
          deliverability: row.deliverabilityReport ? JSON.parse(row.deliverabilityReport) : null,
          deliverabilityCheckedAt: row.deliverabilityCheckedAt,
          folders: row.folders,
          status:
            !row.enabled
              ? "disabled"
              : row.lastSyncError || staleSync || retryable > 0
                ? "attention"
                : "healthy",
        };
      }),
    );
    return c.json({ mailboxes: health, storage: attachmentStorageBackend() });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/oauth", async (c) => {
  try {
    const { workspaceId } = await requireSuperAdmin(c);
    const apps = await prisma.mailboxOAuthApp.findMany({ where: { workspaceId } });
    return c.json({
      providers: providerOptions().map((provider) => {
        const app = apps.find((entry) => entry.provider === provider.provider);
        return {
          ...provider,
          configured: Boolean(app),
          clientId: app?.clientId ?? null,
          tenantId: app?.tenantId ?? null,
          hasSecret: Boolean(app?.clientSecretCiphertext),
        };
      }),
      redirectUri: (() => {
        try {
          return oauthRedirectUri();
        } catch {
          return null;
        }
      })(),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.put("/mailboxes/oauth/:provider", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const provider = normalizeOAuthProvider(c.req.param("provider"));
    const body = await c.req.json().catch(() => ({}));
    const clientId = String(body.clientId ?? "").trim();
    const clientSecret = body.clientSecret === undefined ? undefined : String(body.clientSecret ?? "").trim();
    const tenantId = body.tenantId === undefined ? undefined : String(body.tenantId ?? "").trim() || null;
    if (!clientId) return jsonError(c, 400, "Enter the OAuth client ID.");
    if (clientId.length > 300) return jsonError(c, 400, "That client ID is too long.");
    const existing = await prisma.mailboxOAuthApp.findFirst({ where: { workspaceId, provider } });
    if (!clientSecret && !existing) return jsonError(c, 400, "Enter the OAuth client secret.");
    const row = existing
      ? await prisma.mailboxOAuthApp.update({
          where: { id: existing.id },
          data: {
            clientId,
            tenantId,
            ...(clientSecret ? { clientSecretCiphertext: encryptMailboxSecret(clientSecret) } : {}),
          },
        })
      : await prisma.mailboxOAuthApp.create({
          data: {
            workspaceId,
            provider,
            clientId,
            tenantId,
            clientSecretCiphertext: encryptMailboxSecret(clientSecret as string),
          },
        });
    await audit(user.id, "mailbox.oauth_app_updated", "mailbox_oauth_app", row.id, `Updated ${provider} OAuth app`, {
      provider,
      clientId,
      tenantId,
    });
    return c.json({ ok: true, provider, configured: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/:id/oauth/start", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    if (mailbox.authType !== "oauth") {
      return jsonError(c, 400, "Set this mailbox to OAuth before connecting it.");
    }
    const provider = normalizeOAuthProvider(c.req.query("provider") ?? mailbox.oauthProvider);
    if (mailbox.oauthProvider && provider !== mailbox.oauthProvider) {
      return jsonError(c, 400, `This mailbox is configured for ${mailbox.oauthProvider} sign-in.`);
    }
    const app = await getOAuthApp(workspaceId, provider);
    if (!app) return jsonError(c, 400, `Add a ${provider} OAuth application before connecting this mailbox.`);
    // Older rows may not have stored the provider; the start request is authoritative.
    if (mailbox.oauthProvider !== provider) {
      await prisma.mailbox.update({ where: { id: mailbox.id }, data: { oauthProvider: provider } });
    }
    const pkce = createPkcePair();
    const nonce = crypto.randomUUID();
    const ts = Date.now();
    const state = signOAuthState({ mailboxId: mailbox.id, userId: user.id, workspaceId, ts, nonce });
    // The verifier stays in an HttpOnly signed cookie; only its S256 digest is
    // sent to the provider. The same cookie makes the callback single-use.
    const flow = signOAuthFlow({
      nonce,
      verifier: pkce.verifier,
      mailboxId: mailbox.id,
      userId: user.id,
      workspaceId,
      ts,
    });
    setCookie(c, OAUTH_FLOW_COOKIE, flow, {
      httpOnly: true,
      sameSite: "Lax",
      secure: appOrigin().startsWith("https://"),
      path: "/api/mailboxes/oauth",
      maxAge: 15 * 60,
    });
    return c.json({
      url: authorizationUrl(
        { provider: app.provider, clientId: app.clientId, tenantId: app.tenantId },
        state,
        oauthRedirectUri(),
        pkce.challenge,
      ),
      redirectUri: oauthRedirectUri(),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/oauth/callback", async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const state = verifyOAuthState(c.req.query("state") ?? "");
    if (state.userId !== user.id || state.workspaceId !== workspaceId) {
      return jsonError(c, 400, "The mailbox sign-in link does not belong to this session.");
    }
    const rawFlow = getCookie(c, OAUTH_FLOW_COOKIE);
    deleteCookie(c, OAUTH_FLOW_COOKIE, { path: "/api/mailboxes/oauth" });
    if (!rawFlow) {
      return jsonError(c, 400, "This mailbox sign-in link was already used or has expired. Start again.");
    }
    const flow = verifyOAuthFlow(rawFlow);
    if (
      flow.nonce !== state.nonce ||
      flow.mailboxId !== state.mailboxId ||
      flow.userId !== state.userId ||
      flow.workspaceId !== state.workspaceId
    ) {
      return jsonError(c, 400, "The mailbox sign-in link does not match this browser session.");
    }
    const error = c.req.query("error");
    if (error) return c.redirect(`/settings?tab=mailboxes&oauth=error&reason=${encodeURIComponent(error)}`);
    const code = c.req.query("code");
    if (!code) return jsonError(c, 400, "The mailbox sign-in did not return a code.");
    const mailbox = await prisma.mailbox.findFirst({ where: { id: state.mailboxId, workspaceId } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const app = await getOAuthApp(workspaceId, normalizeOAuthProvider(mailbox.oauthProvider));
    if (!app) return jsonError(c, 400, "The OAuth application for this mailbox was removed.");
    const token = await exchangeAuthorizationCode(app, code, oauthRedirectUri(), flow.verifier);
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: {
        authType: "oauth",
        oauthAccessCiphertext: encryptMailboxSecret(token.access_token as string),
        oauthRefreshCiphertext: token.refresh_token
          ? encryptMailboxSecret(token.refresh_token)
          : mailbox.oauthRefreshCiphertext,
        oauthExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
        oauthScope: token.scope ?? null,
      },
    });
    await audit(user.id, "mailbox.oauth_connected", "mailbox", mailbox.id, `Connected ${mailbox.email} with OAuth`, {
      provider: mailbox.oauthProvider,
    });
    return c.redirect(`/settings?tab=mailboxes&oauth=connected&mailbox=${mailbox.id}`);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.post("/mailboxes/:id/oauth/disconnect", async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    let revoked = false;
    if (mailbox.oauthProvider) {
      const token = mailbox.oauthRefreshCiphertext
        ? decryptMailboxSecret(mailbox.oauthRefreshCiphertext)
        : mailbox.oauthAccessCiphertext
          ? decryptMailboxSecret(mailbox.oauthAccessCiphertext)
          : null;
      // Best effort: a provider outage must not leave local credentials behind.
      revoked = await revokeOAuthToken(normalizeOAuthProvider(mailbox.oauthProvider), token).catch(
        () => false,
      );
    }
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: {
        authType: "password",
        oauthAccessCiphertext: null,
        oauthRefreshCiphertext: null,
        oauthExpiresAt: null,
        oauthScope: null,
      },
    });
    await audit(user.id, "mailbox.oauth_disconnected", "mailbox", mailbox.id, `Disconnected OAuth for ${mailbox.email}`, {
      provider: mailbox.oauthProvider,
      tokenRevoked: revoked,
    });
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/:id/access", entitlementGuard("mail.operations"), async (c) => {
  try {
    await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const [users, access, teamAccess, teams] = await Promise.all([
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
        select: { userId: true, accessLevel: true, expiresAt: true, muteNotifications: true },
      }),
      prisma.mailboxTeamAccess.findMany({
        where: { mailboxId: mailbox.id },
        select: { teamId: true, accessLevel: true, expiresAt: true },
      }),
      prisma.team.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
    const levels = new Map(access.map((entry) => [entry.userId, entry]));
    const teamLevels = new Map(teamAccess.map((entry) => [entry.teamId, entry]));
    return c.json({
      mailbox: { id: mailbox.id, name: mailbox.name, email: mailbox.email },
      users: users.map((user) => ({
        ...user,
        accessLevel: levels.get(user.id)?.accessLevel ?? null,
        expiresAt: levels.get(user.id)?.expiresAt ?? null,
        muteNotifications: levels.get(user.id)?.muteNotifications ?? false,
      })),
      teams: teams.map((team) => ({
        ...team,
        accessLevel: teamLevels.get(team.id)?.accessLevel ?? null,
        expiresAt: teamLevels.get(team.id)?.expiresAt ?? null,
      })),
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

type AccessEntry = {
  userId?: unknown;
  teamId?: unknown;
  accessLevel?: unknown;
  expiresAt?: unknown;
  muteNotifications?: unknown;
};

function expiryValue(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, "Enter a valid mailbox access expiry date.");
  }
  return date;
}

mailboxes.put("/mailboxes/:id/access", entitlementGuard("mail.operations"), async (c) => {
  try {
    const { user, workspaceId } = await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const body = await c.req.json().catch(() => ({}));
    const userEntries: AccessEntry[] = Array.isArray(body.users)
      ? body.users
      : Array.isArray(body.access)
        ? body.access
        : [];
    const teamEntries: AccessEntry[] = Array.isArray(body.teams) ? body.teams : [];

    const seenUsers = new Set<string>();
    const userRows = userEntries
      .map((entry) => ({
        userId: String(entry.userId ?? ""),
        accessLevel: normalizeMailboxAccessLevel(entry.accessLevel),
        expiresAt: expiryValue(entry.expiresAt),
        muteNotifications: Boolean(entry.muteNotifications),
      }))
      .filter((entry) => {
        if (!entry.userId || seenUsers.has(entry.userId)) return false;
        seenUsers.add(entry.userId);
        return true;
      });
    const seenTeams = new Set<string>();
    const teamRows = teamEntries
      .map((entry) => ({
        teamId: String(entry.teamId ?? ""),
        accessLevel: normalizeMailboxAccessLevel(entry.accessLevel),
        expiresAt: expiryValue(entry.expiresAt),
      }))
      .filter((entry) => {
        if (!entry.teamId || seenTeams.has(entry.teamId)) return false;
        seenTeams.add(entry.teamId);
        return true;
      });

    const [validUsers, validTeams] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: userRows.map((row) => row.userId) }, role: { not: "super_admin" }, disabledAt: null },
        select: { id: true },
      }),
      prisma.team.findMany({ where: { id: { in: teamRows.map((row) => row.teamId) } }, select: { id: true } }),
    ]);
    const validUserIds = new Set(validUsers.map((entry) => entry.id));
    const validTeamIds = new Set(validTeams.map((entry) => entry.id));
    if (userRows.some((row) => !validUserIds.has(row.userId))) {
      return jsonError(c, 400, "One or more selected users are not active workspace members.");
    }
    if (teamRows.some((row) => !validTeamIds.has(row.teamId))) {
      return jsonError(c, 400, "One or more selected teams could not be found.");
    }

    await prisma.$transaction(async (tx) => {
      await tx.mailboxAccess.deleteMany({ where: { mailboxId: mailbox.id } });
      await tx.mailboxTeamAccess.deleteMany({ where: { mailboxId: mailbox.id } });
      if (userRows.length) {
        await tx.mailboxAccess.createMany({
          data: userRows.map((row) => ({
            workspaceId,
            mailboxId: mailbox.id,
            userId: row.userId,
            accessLevel: row.accessLevel,
            grantedById: user.id,
            expiresAt: row.expiresAt,
            muteNotifications: row.muteNotifications,
          })),
        });
      }
      if (teamRows.length) {
        await tx.mailboxTeamAccess.createMany({
          data: teamRows.map((row) => ({
            workspaceId,
            mailboxId: mailbox.id,
            teamId: row.teamId,
            accessLevel: row.accessLevel,
            grantedById: user.id,
            expiresAt: row.expiresAt,
          })),
        });
      }
    });
    await audit(user.id, "mailbox.access_updated", "mailbox", mailbox.id, `Updated access for ${mailbox.email}`, {
      users: userRows.map((row) => ({ userId: row.userId, accessLevel: row.accessLevel, expiresAt: row.expiresAt })),
      teams: teamRows.map((row) => ({ teamId: row.teamId, accessLevel: row.accessLevel, expiresAt: row.expiresAt })),
    });
    return c.json({ ok: true, count: userRows.length + teamRows.length });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/:id/access/history", entitlementGuard("mail.operations"), async (c) => {
  try {
    await requireSuperAdmin(c);
    const mailbox = await prisma.mailbox.findUnique({ where: { id: c.req.param("id") } });
    if (!mailbox) return jsonError(c, 404, "That mailbox could not be found.");
    const rows = await prisma.auditLog.findMany({
      where: { entityType: "mailbox", entityId: mailbox.id, action: { startsWith: "mailbox.access" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, action: true, summary: true, metadata: true, createdAt: true, actorId: true },
    });
    return c.json({ history: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/suppressions", entitlementGuard("mail.operations"), async (c) => {
  try {
    await requireSuperAdmin(c);
    const rows = await prisma.emailSuppression.findMany({
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return c.json({ suppressions: rows });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.delete("/mailboxes/suppressions/:id", entitlementGuard("mail.operations"), async (c) => {
  try {
    const { user } = await requireSuperAdmin(c);
    const row = await prisma.emailSuppression.findUnique({ where: { id: c.req.param("id") } });
    if (!row) return jsonError(c, 404, "That suppression could not be found.");
    await removeSuppression(row.workspaceId, row.email);
    await audit(user.id, "mailbox.suppression_removed", "suppression", row.id, `Removed suppression for ${row.email}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/attachments/:id/link", async (c) => {
  try {
    const { user } = await requireUser(c);
    const attachment = await prisma.mailboxAttachment.findUnique({
      where: { id: c.req.param("id") },
      include: { message: { select: { conversation: { select: { id: true, mailboxId: true } } } } },
    });
    if (!attachment) return jsonError(c, 404, "That attachment could not be found.");
    const conversation = await prisma.conversation.findFirst({
      where: { id: attachment.message.conversation.id },
      select: { id: true },
    });
    if (!conversation) return jsonError(c, 404, "That attachment could not be found.");
    const mailboxId = attachment.message.conversation.mailboxId;
    if (mailboxId) await requireMailboxAccess(user, mailboxId, "view");
    if (attachment.scanStatus === "quarantined") {
      return jsonError(c, 403, "This attachment is quarantined by the attachment policy.");
    }
    const token = attachmentDownloadToken(attachment.id, user.id);
    return c.json({
      url: `/api/mailboxes/attachments/${attachment.id}?token=${encodeURIComponent(token)}`,
      expiresInSeconds: 300,
      scanStatus: attachment.scanStatus,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

mailboxes.get("/mailboxes/attachments/:id", async (c) => {
  try {
    const { user } = await requireUser(c);
    const attachment = await prisma.mailboxAttachment.findUnique({
      where: { id: c.req.param("id") },
      include: { message: { select: { conversation: { select: { id: true, mailboxId: true } } } } },
    });
    if (!attachment) return jsonError(c, 404, "That attachment could not be found.");
    const conversation = await prisma.conversation.findFirst({
      where: { id: attachment.message.conversation.id },
      select: { id: true },
    });
    if (!conversation) return jsonError(c, 404, "That attachment could not be found.");
    const mailboxId = attachment.message.conversation.mailboxId;
    if (mailboxId) await requireMailboxAccess(user, mailboxId, "view");
    if (attachment.scanStatus === "quarantined") {
      return jsonError(c, 403, "This attachment is quarantined by the attachment policy.");
    }
    const token = c.req.query("token");
    if (token) {
      try {
        verifyAttachmentDownloadToken(token, attachment.id, user.id);
      } catch (error) {
        return jsonError(c, 403, error instanceof Error ? error.message : "This attachment link is invalid.");
      }
    }
    const bytes = await readAttachmentBytes(attachment);
    await audit(
      user.id,
      "attachment.downloaded",
      "attachment",
      attachment.id,
      `Downloaded attachment ${attachment.filename}`,
      { mailboxId, size: attachment.size },
    );
    const filename = attachment.filename.replace(/["\\\r\n]/g, "_");
    return new Response(bytes, {
      headers: {
        "Content-Type": attachment.contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default mailboxes;
