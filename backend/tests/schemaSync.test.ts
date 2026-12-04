import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";

const prismaDir = join(import.meta.dir, "..", "prisma");

describe("PostgreSQL schema", () => {
  it("stays in sync with the SQLite development schema", () => {
    const sqlite = readFileSync(join(prismaDir, "schema.prisma"), "utf8");
    const postgres = readFileSync(join(prismaDir, "postgresql", "schema.prisma"), "utf8");
    expect(postgres).toBe(sqlite.replace('provider = "sqlite"', 'provider = "postgresql"'));
    expect(postgres).toContain('provider = "postgresql"');
  });

  it("ships PostgreSQL migrations and a full-text index", () => {
    const init = readFileSync(
      join(prismaDir, "postgresql", "migrations", "20261204190000_init", "migration.sql"),
      "utf8",
    );
    expect(init).toContain('CREATE TABLE "public"."Workspace"');
    const search = readFileSync(
      join(prismaDir, "postgresql", "migrations", "20261204191000_contact_search", "migration.sql"),
      "utf8",
    );
    expect(search).toContain("Contact_search_idx");
    expect(search).toContain("to_tsvector");
  });
});
