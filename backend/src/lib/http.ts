import type { Context } from "hono";
import type { User as DbUser } from "@prisma/client";
import { auth } from "./auth";
import { prismaUnscoped } from "./prisma";
import { errorFields, logger } from "./logger";
import { errorCodeForStatus } from "./errorCodes";
import { requestLogPath } from "./requestLog";
import { sessionIdlePolicy } from "./sessionPolicy";

/** Avoid a write on every request while keeping idle detection responsive. */
const SESSION_TOUCH_INTERVAL_MS = 60_000;

export type SafeUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  teamId: string | null;
  workspaceId: string | null;
  permissions: string | null;
  dataScope: string;
  twoFactorEnabled: boolean;
  emailVerified: boolean;
  bootstrapSetupRequired: boolean;
  bootstrapSetupCompletedAt: Date | null;
};

export type SessionUser = { user: DbUser; sessionId: string };

export type AppEnv = {
  Variables: {
    user: SafeUser;
    sessionId: string;
    requestId: string;
    sessionUser: SessionUser | null;
    apiKey: { id: string; scopes: string[]; serviceAccountId: string | null } | null;
  };
};

export function toSafeUser(user: DbUser): SafeUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    image: user.image,
    role: user.role,
    jobTitle: user.jobTitle,
    teamId: user.teamId,
    workspaceId: user.workspaceId,
    permissions: user.permissions,
    dataScope: user.dataScope,
    twoFactorEnabled: user.twoFactorEnabled,
    emailVerified: user.emailVerified,
    bootstrapSetupRequired: user.bootstrapSetupRequired,
    bootstrapSetupCompletedAt: user.bootstrapSetupCompletedAt,
  };
}

export class HttpError extends Error {
  status: number;
  errorCode?: string;
  constructor(status: number, message: string, errorCode?: string) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

function requestIdFor(c: Context): string | undefined {
  const getter = (c as unknown as { get?: (key: string) => unknown }).get;
  const value = getter?.call(c, "requestId");
  return typeof value === "string" && value ? value : undefined;
}

/**
 * One error envelope for the API. `requestId` is also returned in the
 * X-Request-Id response header and is the first thing to search in JSON logs.
 */
export function jsonError(c: Context, status: number, message: string, code?: string) {
  const resolved = code ?? errorCodeForStatus(status);
  c.header("X-Error-Code", resolved);
  return c.json(
    {
      error: message,
      code: resolved,
      requestId: requestIdFor(c) ?? null,
    },
    status as 400,
  );
}

/**
 * Resolves the Better Auth session and loads the app user row. Sessions idle for
 * longer than the configured window are revoked before the request continues.
 */
export async function getSessionUser(c: Context): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  const sessionId = session?.session?.id;
  if (!session?.user?.id || !sessionId) return null;

  const [user, sessionRow] = await Promise.all([
    prismaUnscoped.user.findUnique({ where: { id: session.user.id } }),
    prismaUnscoped.session.findUnique({
      where: { id: sessionId },
      select: { id: true, lastActiveAt: true },
    }),
  ]);
  if (!user || user.disabledAt || !sessionRow) return null;

  const now = Date.now();
  const idleMs = sessionIdlePolicy().idleTimeoutSeconds * 1000;
  const inactiveFor = now - sessionRow.lastActiveAt.getTime();
  if (inactiveFor >= idleMs) {
    await prismaUnscoped.session.deleteMany({
      where: { id: sessionRow.id, lastActiveAt: { lte: new Date(now - idleMs) } },
    });
    return null;
  }
  if (inactiveFor >= SESSION_TOUCH_INTERVAL_MS) {
    await prismaUnscoped.session.updateMany({
      where: { id: sessionRow.id, lastActiveAt: { lte: new Date(now - SESSION_TOUCH_INTERVAL_MS) } },
      data: { lastActiveAt: new Date(now) },
    });
  }
  return { user, sessionId };
}

export function cachedSession(c: Context): SessionUser | null | undefined {
  const getter = (c as unknown as { get: (key: string) => unknown }).get;
  return getter.call(c, "sessionUser") as SessionUser | null | undefined;
}

export async function requireUser(c: Context): Promise<SessionUser> {
  const cached = cachedSession(c);
  const result = cached === undefined ? await getSessionUser(c) : cached;
  if (!result) throw new HttpError(401, "You must be signed in to do that.");
  return result;
}

export async function requireWorkspace(c: Context): Promise<SessionUser & { workspaceId: string }> {
  const result = await requireUser(c);
  if (!result.user.workspaceId) {
    throw new HttpError(403, "Create or join a workspace before using the CRM.");
  }
  return { ...result, workspaceId: result.user.workspaceId };
}

export function isAdminRole(role: string) {
  return role === "super_admin" || role === "admin";
}

export async function requireAdmin(c: Context) {
  const result = await requireWorkspace(c);
  if (!isAdminRole(result.user.role)) {
    throw new HttpError(403, "You do not have permission to do that.");
  }
  return result;
}

export async function requireSuperAdmin(c: Context) {
  const result = await requireWorkspace(c);
  if (result.user.role !== "super_admin") {
    throw new HttpError(403, "Only a Super Admin can manage mailboxes.");
  }
  return result;
}

export function pagination(c: Context) {
  const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
  const requested = Number(c.req.query("pageSize") ?? 25) || 25;
  const pageSize = [25, 50, 100, 1000].includes(requested) ? requested : 25;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

export function query(c: Context, key: string): string | undefined {
  const value = c.req.query(key);
  return value && value !== "" ? value : undefined;
}

export function jsonBody<T>(value: unknown): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value as T;
  }
}

export function handleRouteError(c: Context, error: unknown) {
  if (error instanceof HttpError) {
    return jsonError(c, error.status, error.message, error.errorCode);
  }
  const message = error instanceof Error ? error.message : "Something went wrong.";
  if (/Unique constraint/i.test(message)) {
    return jsonError(c, 409, "That value is already in use.", "CONFLICT");
  }
  const requestId = requestIdFor(c);
  logger.error("http.error", {
    requestId,
    errorCode: "INTERNAL_ERROR",
    method: c.req.method,
    path: requestLogPath(c.req.path),
    ...errorFields(error),
  });
  return jsonError(c, 500, "Something went wrong on our end. Please try again.", "INTERNAL_ERROR");
}
