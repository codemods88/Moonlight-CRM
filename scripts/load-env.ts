/** Loads backend/.env without overriding values already supplied by the host. */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function loadBackendEnv(): void {
  const envFile = join(resolve(import.meta.dir, ".."), "backend", ".env");
  if (!existsSync(envFile)) return;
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
