/**
 * Restores a SQLite backup produced by `bun run db:backup`.
 * Usage: bun scripts/restore-db.ts backups/moonlight-<stamp>.db --force
 */
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, rmSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const source = Bun.argv[2] ? resolve(process.cwd(), Bun.argv[2]) : "";
const force = Bun.argv.includes("--force");
const live = join(root, "backend", "prisma", "dev.db");

if (!source || !existsSync(source)) {
  console.error("[restore] usage: bun scripts/restore-db.ts <backup.db> --force");
  process.exit(1);
}
if (!force) {
  console.error(`[restore] refusing to overwrite ${live} without --force`);
  process.exit(1);
}
if (statSync(source).size < 1024) {
  console.error("[restore] backup file is too small to be a database");
  process.exit(1);
}

try {
  const backup = new Database(source, { readonly: true });
  const integrity = backup.query("PRAGMA integrity_check").get() as { integrity_check: string } | null;
  if (integrity?.integrity_check !== "ok") {
    backup.close();
    throw new Error(`backup integrity check failed: ${integrity?.integrity_check ?? "unknown"}`);
  }
  const tables = backup.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  for (const required of ["Workspace", "User", "Contact", "_prisma_migrations"]) {
    if (!tables.some((table) => table.name === required)) {
      backup.close();
      throw new Error(`backup is missing required table ${required}`);
    }
  }
  backup.close();

  const safety = `${live}.pre-restore-${Date.now()}.db`;
  if (existsSync(live)) copyFileSync(live, safety);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${live}${suffix}`, { force: true });
  copyFileSync(source, live);
  console.log(`[restore] restored ${basename(source)} to ${live}`);
  if (existsSync(safety)) console.log(`[restore] previous database saved at ${safety}`);
} catch (error) {
  console.error(`[restore] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
