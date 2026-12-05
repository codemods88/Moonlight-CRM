import crypto from "node:crypto";
import type { User } from "@prisma/client";
import { effectivePermissions } from "./permissions";
import { prismaUnscoped } from "./prisma";

export const API_KEY_PREFIX = "mk";
export const API_SCOPES = [
  "records.read",
  "records.write",
  "records.delete",
  "records.share",
  "reports.read",
  "imports.manage",
  "sequences.manage",
  "templates.manage",
  "mailboxes.read",
  "mailboxes.reply",
  "users.invite",
  "audit.read",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === "string" && (API_SCOPES as readonly string[]).includes(value);
}

export function normalizeApiScopes(value: unknown): ApiScope[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isApiScope))];
}

export function hashApiKey(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateApiKey(): { token: string; prefix: string; secretHash: string } {
  const secret = crypto.randomBytes(32).toString("base64url");
  const prefix = `${API_KEY_PREFIX}_${crypto.randomBytes(6).toString("hex")}`;
  const token = `${prefix}_${secret}`;
  return { token, prefix, secretHash: hashApiKey(token) };
}

function hashesMatch(expected: string, supplied: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export type ApiKeyIdentity = {
  keyId: string;
  workspaceId: string;
  scopes: ApiScope[];
  user: User;
  serviceAccountId: string | null;
};

/**
 * Authenticates a bearer API key. The secret is compared against a SHA-256
 * digest after lookup by the public prefix; revoked, expired, disabled and
 * cross-workspace keys are rejected.
 */
export async function authenticateApiKey(authorization: string | undefined): Promise<ApiKeyIdentity | null> {
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice(7).trim();
  if (!token.startsWith(`${API_KEY_PREFIX}_`)) return null;
  const parts = token.split("_");
  if (parts.length < 3) return null;
  const prefix = `${parts[0]}_${parts[1]}`;

  const row = await prismaUnscoped.apiKey.findUnique({
    where: { prefix },
    include: {
      user: true,
      serviceAccount: { include: { createdBy: true } },
    },
  });
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return null;
  if (!hashesMatch(row.secretHash, hashApiKey(token))) return null;

  const owner = row.user ?? row.serviceAccount?.createdBy ?? null;
  if (!owner || owner.disabledAt) return null;
  if (row.serviceAccount?.disabledAt) return null;
  if (!owner.workspaceId || owner.workspaceId !== row.workspaceId) return null;

  await prismaUnscoped.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } });

  let scopes: ApiScope[] = [];
  try {
    const parsed = JSON.parse(row.scopes) as unknown;
    scopes = Array.isArray(parsed) ? normalizeApiScopes(parsed) : [];
  } catch {
    return null;
  }
  const ownerPermissions = effectivePermissions(owner);
  scopes = scopes.filter((scope) => ownerPermissions.has(scope));

  return {
    keyId: row.id,
    workspaceId: row.workspaceId,
    scopes,
    user: owner,
    serviceAccountId: row.serviceAccountId,
  };
}
