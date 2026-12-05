/**
 * Prisma accepts query parameters that libpq client tools reject, most notably
 * `schema`, `connection_limit` and `pool_timeout`. pg_dump/pg_restore parse the
 * URL themselves, so pass them a sanitised target and apply a non-public
 * schema explicitly with --schema.
 */
export function libpqTarget(database: string): { url: string; schema: string | null; password: string | null } {
  const parsed = new URL(database);
  const schema = parsed.searchParams.get("schema");
  let password: string | null = null;
  if (parsed.password) {
    try {
      password = decodeURIComponent(parsed.password);
    } catch {
      password = parsed.password;
    }
    parsed.password = "";
  }
  for (const key of [
    "schema",
    "connection_limit",
    "pool_timeout",
    "socket_timeout",
    "pgbouncer",
  ]) {
    parsed.searchParams.delete(key);
  }
  return {
    url: parsed.toString(),
    schema: schema && schema !== "public" ? schema : null,
    password,
  };
}
