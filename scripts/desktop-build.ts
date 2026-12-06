/**
 * Builds the offline desktop distribution.
 *
 * `--prepare` builds only the web bundle, compiled Bun sidecar and migrated
 * template database, which is also what `desktop:dev` runs.
 */
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const prepareOnly = process.argv.includes("--prepare");
const buildRoot = resolve(root, "build/desktop");
const sidecar = resolve(buildRoot, "sidecar/moonlight-server");
const template = resolve(buildRoot, "template/moonlight.db");

async function run(command: string[], env: Record<string, string> = {}) {
  console.log(`[desktop] $ ${command.join(" ")}`);
  const proc = Bun.spawn(command, {
    cwd: root,
    env: { ...process.env, ...env },
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`Command failed (${code}): ${command.join(" ")}`);
}

function assertFile(path: string) {
  if (!existsSync(path) || statSync(path).size === 0) {
    throw new Error(`Expected build output is missing: ${path}`);
  }
}

async function prepare() {
  console.log("[desktop] preparing offline web, sidecar and template database");
  rmSync(buildRoot, { recursive: true, force: true });
  mkdirSync(resolve(buildRoot, "sidecar"), { recursive: true });
  mkdirSync(resolve(buildRoot, "template"), { recursive: true });

  await run(["bun", "run", "build"]);
  await run(["bun", "scripts/desktop-icon.ts"]);
  await run([
    "bun",
    "build",
    "--compile",
    "--minify",
    "--target=bun-linux-x64",
    "backend/src/desktop.ts",
    "--outfile",
    sidecar,
  ]);
  chmodSync(sidecar, 0o755);
  assertFile(sidecar);

  await run(
    [
      "bun",
      "scripts/prisma-cli.ts",
      "migrate",
      "deploy",
      "--schema",
      "backend/prisma/schema.prisma",
    ],
    { DATABASE_URL: `file:${template}` },
  );
  assertFile(template);

  const db = new Database(template, { readonly: true });
  try {
    const tables = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('Workspace', 'Pipeline', 'Contact')")
      .all() as { name: string }[];
    if (tables.length !== 3) throw new Error("Desktop template database is missing required tables.");
    const workspaces = db.query('SELECT COUNT(*) AS n FROM "Workspace"').get() as { n: number };
    if (workspaces.n !== 0) throw new Error("Desktop template database must not contain workspace data.");
  } finally {
    db.close();
  }
  console.log(`[desktop] prepared ${sidecar} and empty template ${template}`);
}

await prepare();
if (prepareOnly) process.exit(0);

await run(
  [
    "bunx",
    "electron-builder",
    "--linux",
    "AppImage",
    "deb",
    "--x64",
    "--publish",
    "never",
    "--config",
    "electron-builder.yml",
  ],
  { CSC_IDENTITY_AUTO_DISCOVERY: "false" },
);
console.log("[desktop] packaged distribution in release/");
