/**
 * Deploys SQLite migrations, first bridging databases created with the
 * pre-rewrite migration history so `migrate deploy` cannot recreate tables.
 */
import { upgradeLegacySqlite } from "./sqlite-upgrade";

try {
  const result = await upgradeLegacySqlite();
  if (result.upgraded) {
    console.log(`[db] upgraded the legacy SQLite migration history. Backup: ${result.backupPath}`);
  }
} catch (error) {
  console.error(`[db] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const proc = Bun.spawn(
  [process.execPath, "scripts/prisma-cli.ts", "migrate", "deploy", "--schema", "backend/prisma/schema.prisma"],
  {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, DATABASE_PROVIDER: "sqlite" },
    stdout: "inherit",
    stderr: "inherit",
  },
);
process.exit(await proc.exited);
