import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { handleRouteError, HttpError, jsonError, requireWorkspace } from "../lib/http";
import { API_SCOPES, generateApiKey, normalizeApiScopes } from "../lib/apiKeys";
import { effectivePermissions, isAdminRole, PERMISSIONS } from "../lib/permissions";
import { audit } from "../services/recordWrite";
import { requiredString, optionalString } from "../lib/validate";

const apiKeys = new Hono();

function safeKey(row: {
  id: string;
  name: string;
  prefix: string;
  scopes: string;
  userId: string | null;
  serviceAccountId: string | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  user?: { id: string; name: string; email: string } | null;
  serviceAccount?: { id: string; name: string } | null;
}) {
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopes) as unknown;
    scopes = Array.isArray(parsed) ? parsed.filter((scope): scope is string => typeof scope === "string") : [];
  } catch {
    scopes = [];
  }
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes,
    userId: row.userId,
    serviceAccountId: row.serviceAccountId,
    owner: row.user ?? null,
    serviceAccount: row.serviceAccount ?? null,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

function expiresAtFrom(value: unknown): Date {
  const days = Number(value ?? 90);
  if (!Number.isFinite(days) || days < 1 || days > 365) {
    throw new HttpError(400, "Choose an expiry between 1 and 365 days.");
  }
  return new Date(Date.now() + Math.round(days) * 86400000);
}

apiKeys.get("/api-keys", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const admin = isAdminRole(user.role);
    const [keys, serviceAccounts] = await Promise.all([
      prisma.apiKey.findMany({
        where: admin ? {} : { userId: user.id },
        include: {
          user: { select: { id: true, name: true, email: true } },
          serviceAccount: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.serviceAccount.findMany({
        where: admin ? {} : { createdById: user.id },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return c.json({
      keys: keys.map(safeKey),
      serviceAccounts,
      scopes: API_SCOPES,
      permissionCatalog: PERMISSIONS,
      canManageAll: admin,
      currentUserId: user.id,
    });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.post("/api-keys", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Key name", 80);
    const scopes = normalizeApiScopes(body.scopes);
    if (!scopes.length) return jsonError(c, 400, "Choose at least one scope.");
    const allowed = effectivePermissions(user);
    const forbidden = scopes.find((scope) => !allowed.has(scope));
    if (forbidden) return jsonError(c, 403, `You cannot grant the ${forbidden} scope.`);

    let serviceAccountId: string | null = null;
    if (body.serviceAccountId) {
      const serviceAccount = await prisma.serviceAccount.findUnique({
        where: { id: String(body.serviceAccountId) },
      });
      if (!serviceAccount || serviceAccount.disabledAt) {
        return jsonError(c, 404, "That service account could not be found.");
      }
      if (!isAdminRole(user.role) && serviceAccount.createdById !== user.id) {
        return jsonError(c, 403, "You can only create keys for your own service accounts.");
      }
      serviceAccountId = serviceAccount.id;
    }

    const expiresAt = expiresAtFrom(body.expiresInDays);
    const generated = generateApiKey();
    const key = await prisma.apiKey.create({
      data: {
        workspaceId: user.workspaceId!,
        name,
        prefix: generated.prefix,
        secretHash: generated.secretHash,
        scopes: JSON.stringify(scopes),
        userId: serviceAccountId ? null : user.id,
        serviceAccountId,
        createdById: user.id,
        expiresAt,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        serviceAccount: { select: { id: true, name: true } },
      },
    });
    await audit(user.id, "api_key.created", "api_key", key.id, `Created API key ${name}`, {
      scopes,
      serviceAccountId,
      expiresAt: expiresAt.toISOString(),
    });
    return c.json({ key: safeKey(key), token: generated.token }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.post("/api-keys/:id/rotate", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.apiKey.findUnique({ where: { id: c.req.param("id") } });
    if (!existing || existing.revokedAt) return jsonError(c, 404, "That API key could not be found.");
    if (!isAdminRole(user.role) && existing.userId !== user.id) {
      return jsonError(c, 403, "You can only rotate your own API keys.");
    }
    const generated = generateApiKey();
    const key = await prisma.$transaction(async (tx) => {
      await tx.apiKey.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
      return tx.apiKey.create({
        data: {
          workspaceId: existing.workspaceId,
          name: existing.name,
          prefix: generated.prefix,
          secretHash: generated.secretHash,
          scopes: existing.scopes,
          userId: existing.userId,
          serviceAccountId: existing.serviceAccountId,
          createdById: user.id,
          expiresAt: expiresAtFrom(90),
        },
        include: {
          user: { select: { id: true, name: true, email: true } },
          serviceAccount: { select: { id: true, name: true } },
        },
      });
    });
    await audit(user.id, "api_key.rotated", "api_key", key.id, `Rotated API key ${key.name}`, {
      replacedKeyId: existing.id,
    });
    return c.json({ key: safeKey(key), token: generated.token }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.delete("/api-keys/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.apiKey.findUnique({ where: { id: c.req.param("id") } });
    if (!existing || existing.revokedAt) return jsonError(c, 404, "That API key could not be found.");
    if (!isAdminRole(user.role) && existing.userId !== user.id) {
      return jsonError(c, 403, "You can only revoke your own API keys.");
    }
    await prisma.apiKey.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
    await audit(user.id, "api_key.revoked", "api_key", existing.id, `Revoked API key ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.post("/service-accounts", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const body = await c.req.json().catch(() => ({}));
    const name = requiredString(body.name, "Service account name", 80);
    const description = optionalString(body.description, "Description", 200);
    const serviceAccount = await prisma.serviceAccount.create({
      data: {
        workspaceId: user.workspaceId!,
        name,
        description,
        createdById: user.id,
      },
    });
    await audit(user.id, "service_account.created", "service_account", serviceAccount.id, `Created service account ${name}`);
    return c.json({ serviceAccount }, 201);
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.patch("/service-accounts/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.serviceAccount.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That service account could not be found.");
    if (!isAdminRole(user.role) && existing.createdById !== user.id) {
      return jsonError(c, 403, "You can only change your own service accounts.");
    }
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.disabled !== "boolean") {
      return jsonError(c, 400, "Provide disabled: true or false.");
    }
    const updated = await prisma.serviceAccount.update({
      where: { id: existing.id },
      data: { disabledAt: body.disabled ? new Date() : null },
    });
    // A paused service account must stop authenticating immediately.
    if (body.disabled) {
      await prisma.apiKey.updateMany({
        where: { serviceAccountId: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await audit(
      user.id,
      body.disabled ? "service_account.disabled" : "service_account.enabled",
      "service_account",
      existing.id,
      `${body.disabled ? "Paused" : "Re-enabled"} service account ${existing.name}`,
    );
    return c.json({ serviceAccount: updated });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

apiKeys.delete("/service-accounts/:id", async (c) => {
  try {
    const { user } = await requireWorkspace(c);
    const existing = await prisma.serviceAccount.findUnique({ where: { id: c.req.param("id") } });
    if (!existing) return jsonError(c, 404, "That service account could not be found.");
    if (!isAdminRole(user.role) && existing.createdById !== user.id) {
      return jsonError(c, 403, "You can only delete your own service accounts.");
    }
    await prisma.serviceAccount.delete({ where: { id: existing.id } });
    await audit(user.id, "service_account.deleted", "service_account", existing.id, `Deleted service account ${existing.name}`);
    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error);
  }
});

export default apiKeys;
