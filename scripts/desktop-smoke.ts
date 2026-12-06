/**
 * Verifies the packaged desktop resources without a display server:
 * - extracts the newest AppImage (when present)
 * - starts its compiled sidecar against a throwaway SQLite database
 * - checks the API health endpoint and the built SPA
 * - shuts the sidecar down through its stdin control channel
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const release = resolve(root, "release");
const working = mkdtempSync(join(tmpdir(), "moonlight-desktop-smoke-"));
let sidecar = resolve(root, "build/desktop/sidecar/moonlight-server");
let web = resolve(root, "dist");
let template = resolve(root, "build/desktop/template/moonlight.db");

function fail(message: string): never {
  throw new Error(message);
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolvePort(port) : reject(new Error("Could not allocate a smoke-test port."))));
    });
  });
}

async function waitForHealth(origin: string, proc: ReturnType<typeof Bun.spawn>) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (proc.exitCode !== null) fail(`sidecar exited before becoming healthy (code ${proc.exitCode})`);
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) {
        const body = (await response.json()) as { ok?: boolean; app?: string };
        if (body.ok && body.app === "Moonlight CRM") return;
      }
    } catch {
      /* starting */
    }
    await Bun.sleep(150);
  }
  fail("sidecar health check timed out");
}

try {
  if (existsSync(release)) {
    const image = readdirSync(release).find((name) => name.endsWith(".AppImage"));
    if (image) {
      console.log(`[smoke] extracting ${image}`);
      const extract = Bun.spawn([resolve(release, image), "--appimage-extract"], {
        cwd: working,
        stdout: "ignore",
        stderr: "inherit",
      });
      if ((await extract.exited) !== 0) fail("AppImage extraction failed");
      const resources = resolve(working, "squashfs-root/resources");
      sidecar = resolve(resources, "sidecar/moonlight-server");
      web = resolve(resources, "web");
      template = resolve(resources, "template/moonlight.db");
      const desktopEntry = readdirSync(resolve(working, "squashfs-root")).find((name) => name.endsWith(".desktop"));
      if (desktopEntry) {
        const entry = readFileSync(resolve(working, "squashfs-root", desktopEntry), "utf8");
        if (/^Exec=.*--no-sandbox/m.test(entry)) fail("AppImage launcher disables the Chromium sandbox");
      }
      console.log("[smoke] testing resources from the extracted AppImage");
    }
  }

  for (const required of [sidecar, template, resolve(web, "index.html")]) {
    if (!existsSync(required)) fail(`packaged resource is missing: ${required}`);
  }
  chmodSync(sidecar, 0o755);

  const dataDir = join(working, "data");
  mkdirSync(dataDir, { recursive: true });
  const database = join(dataDir, "smoke.db");
  copyFileSync(template, database);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const authSecret = "desktop-smoke-secret-0123456789abcdef0123456789abcdef";
  const accessToken = "desktop-smoke-access-0123456789abcdef0123456789abcdef";
  const proc = Bun.spawn([sidecar], {
    cwd: dataDir,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      NODE_ENV: "production",
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      APP_ORIGIN: origin,
      BETTER_AUTH_URL: origin,
      TRUSTED_ORIGINS: origin,
      DATABASE_URL: `file:${database}`,
      MOONLIGHT_STATIC_DIR: web,
      DESKTOP_MODE: "1",
      ALLOW_OPEN_BOOTSTRAP: "true",
      REQUIRE_EMAIL_VERIFICATION: "false",
    },
  });

  proc.stdin.write(JSON.stringify({ type: "init", secret: authSecret, accessToken }) + "\n");
  await waitForHealth(origin, proc);
  const page = await fetch(origin, { signal: AbortSignal.timeout(2_000) });
  const html = await page.text();
  if (!page.ok || !html.includes('id="root"')) fail("packaged SPA did not load");
  const denied = await fetch(`${origin}/api/__probe`, { signal: AbortSignal.timeout(2_000) });
  if (denied.status !== 401) fail(`desktop API without the launch cookie expected 401, received ${denied.status}`);
  const cookie = { cookie: `moonlight_desktop=${accessToken}` };
  const me = await fetch(`${origin}/api/me`, { headers: cookie, signal: AbortSignal.timeout(2_000) });
  if (me.status !== 401) fail(`signed-out /api/me expected 401, received ${me.status}`);
  const syncStatus = await fetch(`${origin}/api/desktop/sync/status`, {
    headers: cookie,
    signal: AbortSignal.timeout(2_000),
  });
  if (syncStatus.status !== 401) {
    fail(`signed-out desktop sync status expected 401, received ${syncStatus.status}`);
  }
  const allowed = await fetch(`${origin}/api/__probe`, { headers: cookie, signal: AbortSignal.timeout(2_000) });
  if (allowed.status !== 404) fail(`desktop API with the launch cookie expected 404 for an unknown route, received ${allowed.status}`);

  proc.stdin.write(JSON.stringify({ type: "shutdown" }) + "\n");
  proc.stdin.end();
  const exited = await Promise.race([proc.exited, Bun.sleep(6_000).then(() => -1)]);
  if (exited !== 0) {
    const stderr = await new Response(proc.stderr).text();
    fail(`sidecar did not shut down cleanly (${String(exited)}): ${stderr.slice(-800)}`);
  }
  console.log(`[smoke] passed: health, SPA, launch-token gate and graceful shutdown via ${sidecar}`);
} finally {
  rmSync(working, { recursive: true, force: true });
}
