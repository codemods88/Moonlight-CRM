import path from "node:path";
import fs from "node:fs";

/**
 * Resolves the workspace paths and fills in environment defaults before any
 * module (Prisma, Better Auth) reads process.env.
 */
export const projectRoot = path.resolve(import.meta.dir, "../../..");
export const backendDir = path.join(projectRoot, "backend");
export const prismaDir = path.join(backendDir, "prisma");
export const databaseFile = path.join(prismaDir, "dev.db");

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = `file:${databaseFile}`;
}
if (!process.env.BETTER_AUTH_URL) {
  process.env.BETTER_AUTH_URL = process.env.APP_URL ?? "http://localhost:3000";
}
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "development";
}

export function ensureDatabaseDirectory() {
  fs.mkdirSync(prismaDir, { recursive: true });
}
