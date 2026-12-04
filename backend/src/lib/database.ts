export type DatabaseProvider = "sqlite" | "postgresql";

/**
 * Prisma generates a provider-specific client. Runtime code only needs to know
 * which schema/migration directory and Better Auth adapter provider to use.
 * DATABASE_PROVIDER wins when set; otherwise the URL scheme decides.
 */
export function databaseProvider(): DatabaseProvider {
  const explicit = (process.env.DATABASE_PROVIDER ?? "").trim().toLowerCase();
  if (explicit === "postgres" || explicit === "postgresql") return "postgresql";
  if (explicit === "sqlite") return "sqlite";
  return /^postgres(ql)?:\/\//i.test(process.env.DATABASE_URL ?? "") ? "postgresql" : "sqlite";
}

export function isPostgres(): boolean {
  return databaseProvider() === "postgresql";
}

export const SQLITE_SCHEMA = "backend/prisma/schema.prisma";
export const POSTGRES_SCHEMA = "backend/prisma/postgresql/schema.prisma";

export function activeSchemaPath(): string {
  return isPostgres() ? POSTGRES_SCHEMA : SQLITE_SCHEMA;
}
