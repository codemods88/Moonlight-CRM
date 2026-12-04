/**
 * Loads backend/.env before defaulting runtime configuration. Bun loads .env
 * from the working directory, but the application keeps its env file next to
 * the backend so the API and Prisma CLI agree on the database.
 */
import path from "node:path";
import fs from "node:fs";

export const projectRoot = path.resolve(import.meta.dir, "../../..");
export const backendDir = path.join(projectRoot, "backend");
export const prismaDir = path.join(backendDir, "prisma");
export const databaseFile = path.join(prismaDir, "dev.db");

function loadBackendEnv() {
  try {
    const raw = fs.readFileSync(path.join(backendDir, ".env"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[match[1]] === undefined) process.env[match[1]] = value;
    }
  } catch {
    /* backend/.env is optional; defaults and process env still work */
  }
}

loadBackendEnv();

if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = `file:${databaseFile}`;
}
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "development";
}
if (!process.env.BETTER_AUTH_URL) {
  const publicOrigin = process.env.APP_ORIGIN ?? process.env.APP_URL;
  if (!publicOrigin && process.env.NODE_ENV === "production") {
    throw new Error(
      "APP_ORIGIN or BETTER_AUTH_URL must be set to the public application origin in production.",
    );
  }
  process.env.BETTER_AUTH_URL = publicOrigin ?? "http://localhost:3000";
}

export function ensureDatabaseDirectory() {
  fs.mkdirSync(prismaDir, { recursive: true });
}
