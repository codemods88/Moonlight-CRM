/**
 * Runs the Prisma CLI with backend/.env loaded. Prisma only discovers .env in
 * the working directory or next to the schema, while this project keeps its
 * environment file at backend/.env.
 */
import { resolve } from "node:path";
import { loadBackendEnv } from "./load-env";

const root = resolve(import.meta.dir, "..");
loadBackendEnv();

const proc = Bun.spawn(["bunx", "prisma", ...Bun.argv.slice(2)], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
  env: process.env,
});
process.exit(await proc.exited);
