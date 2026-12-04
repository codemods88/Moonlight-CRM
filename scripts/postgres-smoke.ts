/**
 * Verifies a freshly migrated PostgreSQL database with the generated
 * PostgreSQL Prisma client. Run after:
 *   bun run db:sync:postgres
 *   bunx prisma generate --schema backend/prisma/postgresql/schema.prisma
 *   bun run db:deploy:postgres
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let workspaceId: string | undefined;

try {
  const tables = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
  );
  const names = new Set(tables.map((row) => row.table_name));
  for (const required of ["Workspace", "User", "Contact", "AppSetting", "_prisma_migrations"]) {
    if (!names.has(required)) throw new Error(`missing table ${required}`);
  }

  const indexes = await prisma.$queryRawUnsafe<{ indexname: string }[]>(
    "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
  );
  if (!indexes.some((row) => row.indexname === "Contact_search_idx")) {
    throw new Error("missing Contact_search_idx");
  }

  const workspace = await prisma.workspace.create({
    data: { name: `Postgres smoke ${suffix}`, slug: `postgres-smoke-${suffix}` },
  });
  workspaceId = workspace.id;
  const user = await prisma.user.create({
    data: {
      workspaceId: workspace.id,
      name: "Postgres Smoke",
      email: `postgres-smoke-${suffix}@example.com`,
    },
  });
  const company = await prisma.company.create({
    data: {
      workspaceId: workspace.id,
      name: `Smoke Company ${suffix}`,
      domain: `smoke-${suffix}.example`,
      industry: "Testing",
      city: "Test City",
      ownerId: user.id,
    },
  });
  const contact = await prisma.contact.create({
    data: {
      workspaceId: workspace.id,
      firstName: "Smoke",
      lastName: `Postgres${suffix}`,
      email: `contact-${suffix}@example.com`,
      city: "Test City",
      lifecycleStage: "lead",
      leadStatus: "new",
      ownerId: user.id,
      companyId: company.id,
    },
  });
  const hits = await prisma.$queryRawUnsafe<{ contactId: string }[]>(
    `SELECT c.id AS "contactId"
     FROM "Contact" c
     LEFT JOIN "Company" co ON co.id = c."companyId"
     WHERE c."workspaceId" = $1
       AND c."deletedAt" IS NULL
       AND (to_tsvector('simple', coalesce(c."firstName", '') || ' ' || coalesce(c."lastName", '') || ' ' || coalesce(c.email, ''))
              @@ websearch_to_tsquery('simple', $2)
            OR co.name ILIKE $3)
     LIMIT 20`,
    workspace.id,
    `Postgres${suffix}`,
    `%Postgres${suffix}%`,
  );
  if (!hits.some((row) => row.contactId === contact.id)) {
    throw new Error("PostgreSQL full-text search did not find the smoke contact");
  }

  console.log("[postgres-smoke] migrations, tenant writes and full-text search verified");
} finally {
  if (workspaceId) {
    await prisma.workspace.delete({ where: { id: workspaceId } }).catch(() => undefined);
  }
  await prisma.$disconnect();
}
