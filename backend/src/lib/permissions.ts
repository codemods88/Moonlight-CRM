import type { User } from "@prisma/client";
import type { Context } from "hono";
import { HttpError } from "./http";

export const PERMISSIONS = [
  { key: "records.read", label: "View CRM records" },
  { key: "records.write", label: "Create and edit CRM records" },
  { key: "records.delete", label: "Delete CRM records" },
  { key: "records.share", label: "Share CRM records" },
  { key: "reports.read", label: "View reports" },
  { key: "imports.manage", label: "Import data" },
  { key: "sequences.manage", label: "Manage sequences" },
  { key: "templates.manage", label: "Manage email templates" },
  { key: "mailboxes.read", label: "Read mailboxes" },
  { key: "mailboxes.reply", label: "Reply and send from mailboxes" },
  { key: "mailboxes.manage", label: "Configure mailboxes and access" },
  { key: "users.invite", label: "Invite users" },
  { key: "users.manage", label: "Manage users and roles" },
  { key: "settings.manage", label: "Change workspace settings" },
  { key: "audit.read", label: "Read and export the audit log" },
  { key: "backups.manage", label: "Manage database backups" },
  { key: "api_keys.manage", label: "Manage API keys and service accounts" },
  { key: "automation.manage", label: "Manage automation, webhooks and integrations" },
] as const;

export type Permission = (typeof PERMISSIONS)[number]["key"];
export const PERMISSION_KEYS = PERMISSIONS.map((permission) => permission.key);

const MEMBER_DEFAULTS: Permission[] = [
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
  "api_keys.manage",
];

const ADMIN_DEFAULTS: Permission[] = [
  ...PERMISSION_KEYS,
];

export type PermissionUser = Pick<User, "role" | "permissions" | "dataScope" | "teamId">;

export function isAdminRole(role: string): boolean {
  return role === "super_admin" || role === "admin";
}

export function roleDefaults(role: string): Permission[] {
  return role === "super_admin" || role === "admin" ? [...ADMIN_DEFAULTS] : [...MEMBER_DEFAULTS];
}

export function parsePermissionList(value: string | null | undefined): Permission[] | null {
  if (value === null || value === undefined) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid = new Set(PERMISSION_KEYS);
    return parsed.filter((item): item is Permission => typeof item === "string" && valid.has(item as Permission));
  } catch {
    return null;
  }
}

/** Explicit per-user permissions replace the role defaults; null keeps the role defaults. */
export function effectivePermissions(user: PermissionUser): Set<Permission> {
  const explicit = parsePermissionList(user.permissions);
  return new Set(explicit ?? roleDefaults(user.role));
}

export function hasPermission(user: PermissionUser, permission: Permission): boolean {
  return effectivePermissions(user).has(permission);
}

export function serializePermissions(permissions: Permission[]): string {
  return JSON.stringify([...new Set(permissions)]);
}

export function isValidDataScope(value: unknown): value is "workspace" | "team" | "own" {
  return value === "workspace" || value === "team" || value === "own";
}

export function normalizeDataScope(value: unknown, fallback = "workspace"): "workspace" | "team" | "own" {
  return isValidDataScope(value) ? value : (fallback as "workspace" | "team" | "own");
}

/**
 * Admins and Super Admins always see the whole workspace. A member can be
 * restricted to their team or to records they own, or fall back to the
 * workspace-wide teamScoping preference for backwards compatibility.
 */
export function visibleOwnerIdsFor(
  user: Pick<User, "id" | "role" | "teamId" | "dataScope">,
  teamScoping: boolean,
  teamMemberIds: string[],
): string[] | undefined {
  if (isAdminRole(user.role)) return undefined;
  if (user.dataScope === "own") return [user.id];
  if (user.dataScope === "team" || teamScoping) {
    return teamMemberIds.length ? teamMemberIds : [user.id];
  }
  return undefined;
}

export function requiredPermission(
  method: string,
  path: string,
): Permission | null {
  const verb = method.toUpperCase();
  const read = verb === "GET" || verb === "HEAD";
  const remove = verb === "DELETE";
  const normalized = path.replace(/^\/api/, "");

  if (normalized.startsWith("/api-keys") || normalized.startsWith("/service-accounts")) return "api_keys.manage";
  // Quarantine review is deliberately self-enforcing: a mailbox manager can
  // review their mailbox without holding the workspace-wide mailboxes.manage
  // permission, so the router checks mailbox access (or Super Admin) itself.
  if (normalized.startsWith("/attachments") || normalized.startsWith("/attachment-quarantine")) {
    return read ? "mailboxes.read" : "mailboxes.reply";
  }
  if (normalized === "/events" || normalized === "/entitlements") return "records.read";
  if (normalized.startsWith("/ai")) {
    if (normalized === "/ai/status" || normalized === "/ai/summarize" || normalized === "/ai/draft") {
      return "records.read";
    }
    return "records.write";
  }
  if (normalized.startsWith("/automation")) return "automation.manage";
  if (normalized.startsWith("/calendar")) return null;
  if (normalized.startsWith("/settings/audit")) return "audit.read";
  if (
    normalized.startsWith("/settings/plan") ||
    normalized.startsWith("/settings/secrets") ||
    normalized.startsWith("/settings/ai-provider")
  ) {
    return "settings.manage";
  }
  if (normalized.startsWith("/settings/users")) return "users.manage";
  if (normalized.startsWith("/account/reset-link")) return "users.manage";
  if (normalized.startsWith("/settings/workspace")) return "settings.manage";
  if (normalized.startsWith("/settings/teams")) return "settings.manage";
  if (normalized.startsWith("/settings/pipelines")) return "settings.manage";
  if (normalized.startsWith("/settings/custom-fields") || normalized.startsWith("/settings/customFields")) {
    return read ? "records.read" : "settings.manage";
  }
  if (normalized.startsWith("/workspaces/invites")) return "users.invite";
  if (normalized.startsWith("/backups")) return "backups.manage";
  if (normalized.startsWith("/mailboxes") || normalized.startsWith("/mailbox-quarantine")) {
    return read ? "mailboxes.read" : "mailboxes.manage";
  }
  if (
    normalized.startsWith("/conversations") ||
    normalized.startsWith("/outbox") ||
    normalized.startsWith("/quarantine")
  ) {
    return read ? "mailboxes.read" : "mailboxes.reply";
  }
  if (normalized === "/meta" || normalized.startsWith("/notifications")) return "records.read";
  if (normalized.startsWith("/reports")) return "reports.read";
  if (normalized.startsWith("/imports")) return "imports.manage";
  if (normalized.startsWith("/sequences")) return "sequences.manage";
  if (normalized.startsWith("/templates")) return "templates.manage";
  if (normalized.startsWith("/custom-fields") || normalized.startsWith("/customFields")) {
    return read ? "records.read" : "settings.manage";
  }
  if (normalized.startsWith("/sync")) return read ? "records.read" : "records.write";
  if (normalized.startsWith("/records")) return read ? "records.read" : "records.share";
  if (normalized.startsWith("/trash")) return remove ? "records.delete" : read ? "records.read" : "records.write";
  if (
    normalized.startsWith("/contacts") ||
    normalized.startsWith("/companies") ||
    normalized.startsWith("/deals") ||
    normalized.startsWith("/quotes") ||
    normalized.startsWith("/invoices") ||
    normalized.startsWith("/products") ||
    normalized.startsWith("/tickets") ||
    normalized.startsWith("/tasks") ||
    normalized.startsWith("/activities") ||
    normalized.startsWith("/views") ||
    normalized.startsWith("/search")
  ) {
    return remove ? "records.delete" : read ? "records.read" : "records.write";
  }
  return null;
}

export async function requirePermission(c: Context, permission: Permission): Promise<void> {
  const apiKey = c.get("apiKey") as { scopes?: string[] } | undefined;
  if (apiKey) {
    if (!apiKey.scopes?.includes(permission)) {
      throw new HttpError(403, `This API key does not have the ${permission} scope.`);
    }
    return;
  }
  const session = c.get("sessionUser") as { user: PermissionUser } | null | undefined;
  if (!session?.user) throw new HttpError(401, "You must be signed in to do that.");
  if (!hasPermission(session.user, permission)) {
    throw new HttpError(403, "Your access rules do not allow that action.");
  }
}
