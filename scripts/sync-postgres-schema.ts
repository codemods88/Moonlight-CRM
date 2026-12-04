/**
 * The application keeps one model definition and two datasource providers.
 * This copies backend/prisma/schema.prisma to the PostgreSQL schema, changing
 * only the datasource provider. Run with --check in CI to detect drift.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const sourcePath = join(root, "backend", "prisma", "schema.prisma");
const targetPath = join(root, "backend", "prisma", "postgresql", "schema.prisma");
const source = readFileSync(sourcePath, "utf8");
const expected = source.replace('provider = "sqlite"', 'provider = "postgresql"');

if (!expected.includes('provider = "postgresql"')) {
  console.error("[postgres-schema] could not find the SQLite datasource provider in schema.prisma");
  process.exit(1);
}

if (Bun.argv.includes("--check")) {
  if (!existsSync(targetPath) || readFileSync(targetPath, "utf8") !== expected) {
    console.error("[postgres-schema] PostgreSQL schema is out of sync. Run: bun run db:sync:postgres");
    process.exit(1);
  }
  console.log("[postgres-schema] PostgreSQL schema is in sync.");
  process.exit(0);
}

mkdirSync(dirname(targetPath), { recursive: true });
writeFileSync(targetPath, expected);
console.log(`[postgres-schema] wrote ${targetPath}`);
