/**
 * Runs the Prisma CLI with backend/.env loaded. Prisma only discovers .env in
 * the working directory or next to the schema, while this project keeps its
 * environment file at backend/.env.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const envFile = join(root, "backend", ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

const proc = Bun.spawn(["bunx", "prisma", ...Bun.argv.slice(2)], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env: process.env,
});
process.exit(await proc.exited);
