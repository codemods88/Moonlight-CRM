import type { Context } from "hono";
import type { User as DbUser } from "@prisma/client";
import { auth } from "./auth";
import { prisma } from "./prisma";

export type SafeUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: string;
  jobTitle: string | null;
  teamId: string | null;
};

export type AppEnv = {
  Variables: {
    user: SafeUser;
    sessionId: string;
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
  };
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function jsonError(c: Context, status: number, message: string) {
  return c.json({ error: message }, status as 400);
}

/** Resolves the Better Auth session and loads the app user row. */
export async function getSessionUser(c: Context): Promise<{ user: DbUser; sessionId: string } | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user || user.disabledAt) return null;
  return { user, sessionId: session.session?.id ?? "" };
}

export async function requireUser(c: Context): Promise<{ user: DbUser; sessionId: string }> {
  const result = await getSessionUser(c);
  if (!result) throw new HttpError(401, "You must be signed in to do that.");
  return result;
}

export function isAdminRole(role: string) {
  return role === "super_admin" || role === "admin";
}

export async function requireAdmin(c: Context) {
  const result = await requireUser(c);
  if (!isAdminRole(result.user.role)) {
    throw new HttpError(403, "You do not have permission to do that.");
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
    return jsonError(c, error.status, error.message);
  }
  const message = error instanceof Error ? error.message : "Something went wrong.";
  if (/Unique constraint/i.test(message)) {
    return jsonError(c, 409, "That value is already in use.");
  }
  console.error("[api]", message);
  return jsonError(c, 500, "Something went wrong on our end. Please try again.");
}
