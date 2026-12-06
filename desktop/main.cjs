const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, session, shell } = require("electron");
const { randomBytes } = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

app.setName("Moonlight CRM");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
}

let mainWindow = null;
let sidecar = null;
let appOrigin = "";
let quitting = false;
let starting = null;
let logPath = "";
const accessToken = randomBytes(32).toString("hex");

function dataDir() {
  return app.getPath("userData");
}

function log(message, error) {
  const line = `[${new Date().toISOString()}] ${message}${error ? ` ${error.stack ?? error}` : ""}\n`;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, line);
  } catch {
    /* logging must never stop the app */
  }
  if (error) console.error(line.trim(), error);
  else console.log(line.trim());
}

function sidecarPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "sidecar", process.platform === "win32" ? "moonlight-server.exe" : "moonlight-server")
    : path.join(app.getAppPath(), "build", "desktop", "sidecar", process.platform === "win32" ? "moonlight-server.exe" : "moonlight-server");
}

function webRoot() {
  return app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(app.getAppPath(), "dist");
}

function templateDatabase() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "template", "moonlight.db")
    : path.join(app.getAppPath(), "build", "desktop", "template", "moonlight.db");
}

function localDatabase() {
  return path.join(dataDir(), "moonlight.db");
}

function ensureDatabase() {
  fs.mkdirSync(dataDir(), { recursive: true });
  const target = localDatabase();
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return target;
  const template = templateDatabase();
  if (!fs.existsSync(template)) {
    throw new Error(`Desktop database template is missing: ${template}. Run "bun run desktop:prepare".`);
  }
  if (fs.existsSync(target)) fs.rmSync(target, { force: true });
  fs.copyFileSync(template, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
  log(`created local database at ${target}`);
  return target;
}

function secretFile() {
  return path.join(dataDir(), "local-secret.json");
}

async function loadOrCreateSecret() {
  const file = secretFile();
  let encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable();
  if (encryptionAvailable) {
    try {
      // basic_text is Electron's hardcoded-password fallback on Linux without
      // Secret Service/KWallet; treat it as no secure credential store.
      if (safeStorage.getSelectedStorageBackend() === "basic_text") encryptionAvailable = false;
    } catch {
      /* older Electron or platform without backend introspection */
    }
  }
  if (fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (stored.encrypted) {
      if (!encryptionAvailable) {
        throw new Error("The local encryption key is unavailable. Unlock the OS keychain and try again.");
      }
      const decrypted = await safeStorage.decryptStringAsync(Buffer.from(stored.value, "base64"));
      if (decrypted.shouldReEncrypt) {
        const encrypted = await safeStorage.encryptStringAsync(decrypted.result);
        fs.writeFileSync(
          file,
          JSON.stringify({ version: 1, encrypted: true, value: encrypted.toString("base64") }),
          { mode: 0o600 },
        );
      }
      return decrypted.result;
    }
    if (!encryptionAvailable) return stored.value;
  }

  const secret = randomBytes(48).toString("base64url");
  if (encryptionAvailable) {
    const encrypted = await safeStorage.encryptStringAsync(secret);
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, encrypted: true, value: encrypted.toString("base64") }),
      { mode: 0o600 },
    );
  } else {
    // Linux without a Secret Service/KWallet is the only fallback. Keep the file
    // owner-only and clearly warn rather than pretending it is OS-encrypted.
    fs.writeFileSync(file, JSON.stringify({ version: 1, encrypted: false, value: secret }), { mode: 0o600 });
    log("warning: OS credential encryption is unavailable; local auth secret is protected by file permissions only");
  }
  return secret;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error("Could not allocate a loopback port."))));
    });
  });
}

async function waitForHealth(origin, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Desktop server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        const body = await response.json();
        if (body?.ok === true && body?.app === "Moonlight CRM") return;
      }
    } catch {
      /* server is still starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("Desktop server did not become healthy.");
}

async function launchSidecar() {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const db = ensureDatabase();
    const secret = await loadOrCreateSecret();
    const childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    delete childEnv.BETTER_AUTH_SECRET;
    delete childEnv.DESKTOP_ACCESS_TOKEN;
    const child = spawn(sidecarPath(), [], {
      cwd: dataDir(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...childEnv,
        NODE_ENV: "production",
        API_HOST: "127.0.0.1",
        API_PORT: String(port),
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: origin,
        TRUSTED_ORIGINS: origin,
        DATABASE_URL: `file:${db}`,
        MOONLIGHT_STATIC_DIR: webRoot(),
        DESKTOP_MODE: "1",
        // A desktop install is a single-user, loopback-only instance. Keep the
        // first-run wizard available without requiring a server setup token.
        ALLOW_OPEN_BOOTSTRAP: "true",
        REQUIRE_EMAIL_VERIFICATION: "false",
      },
    });
    sidecar = child;
    // Secrets never appear in argv or the child environment. The sidecar waits
    // for this line before importing the auth or server modules.
    child.stdin.write(JSON.stringify({ type: "init", secret, accessToken }) + "\n");
    child.stdout.on("data", (chunk) => log(`sidecar: ${chunk.toString().trimEnd()}`));
    child.stderr.on("data", (chunk) => log(`sidecar stderr: ${chunk.toString().trimEnd()}`));
    child.on("exit", (code, signal) => {
      if (sidecar === child) sidecar = null;
      if (!quitting) log(`sidecar exited code=${code} signal=${signal}`);
    });
    try {
      await waitForHealth(origin, child);
      appOrigin = origin;
      log(`desktop server ready at ${origin}`);
      return origin;
    } catch (error) {
      lastError = error;
      log(`desktop server launch attempt ${attempt} failed`, error);
      await stopSidecar(child);
    }
  }
  throw lastError ?? new Error("Desktop server failed to start.");
}

function stopSidecar(child = sidecar) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    child.once("exit", finish);
    try {
      child.stdin.write(JSON.stringify({ type: "shutdown" }) + "\n");
      child.stdin.end();
    } catch {
      /* stdin already gone */
    }
    setTimeout(() => {
      if (settled) return;
      try {
        child.kill("SIGTERM");
      } catch {
        /* already exited */
      }
    }, 4_000);
    setTimeout(() => {
      if (settled) return;
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already exited */
        }
      }
      finish();
    }, 7_000);
  });
}

function trustedSender(event) {
  const frame = event.senderFrame;
  if (!frame || !appOrigin) return false;
  try {
    return new URL(frame.url).origin === appOrigin;
  } catch {
    return false;
  }
}

function openExternal(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") void shell.openExternal(parsed.toString());
  } catch {
    /* malformed URL */
  }
}

function hardenContents(contents) {
  contents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin === appOrigin) return;
    } catch {
      /* malformed URL */
    }
    event.preventDefault();
    openExternal(url);
  });
  contents.on("will-redirect", (event, url) => {
    try {
      if (new URL(url).origin === appOrigin) return;
    } catch {
      /* malformed URL */
    }
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

async function createWindow(origin) {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: "#0f1115",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.once("ready-to-show", () => win.show());
  win.webContents.on("did-fail-load", (_event, code, description) => {
    log(`renderer failed to load (${code}): ${description}`);
  });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  await win.loadURL(origin);
}

async function start() {
  logPath = path.join(dataDir(), "logs", "desktop.log");
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  app.on("web-contents-created", (_event, contents) => hardenContents(contents));

  ipcMain.handle("desktop:info", (event) => {
    if (!trustedSender(event)) throw new Error("Untrusted desktop IPC sender.");
    return {
      version: app.getVersion(),
      platform: process.platform,
      packaged: app.isPackaged,
    };
  });

  starting = launchSidecar();
  const origin = await starting;
  starting = null;
  await session.defaultSession.cookies.set({
    url: origin,
    name: "moonlight_desktop",
    value: accessToken,
    httpOnly: true,
    sameSite: "strict",
    secure: false,
  });
  await createWindow(origin);
}

if (gotLock) {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(start).catch((error) => {
    log("desktop startup failed", error);
    dialog.showErrorBox(
      "Moonlight CRM could not start",
      `${error.message ?? error}\n\nLog: ${logPath || path.join(dataDir(), "logs", "desktop.log")}`,
    );
    void stopSidecar().finally(() => app.exit(1));
  });

  app.on("activate", () => {
    if (mainWindow) return;
    if (starting) {
      void starting.then((origin) => createWindow(origin)).catch(() => undefined);
      return;
    }
    if (appOrigin) void createWindow(appOrigin);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    void stopSidecar().finally(() => app.exit(0));
  });
}
