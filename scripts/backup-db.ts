import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const source = join(root, "backend", "prisma", "dev.db");
const outDir = join(root, "backups");

if (!existsSync(source)) {
  console.error(`[backup] database not found at ${source}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[:]/g, "-");
const target = join(outDir, `moonlight-${stamp}.db`);

try {
  const db = new Database(source);
  // Fold the write-ahead log into the main file before taking a copy.
  db.run("PRAGMA wal_checkpoint(FULL)");
  db.run(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  db.close();
  console.log(target);
} catch (error) {
  console.error(`[backup] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
