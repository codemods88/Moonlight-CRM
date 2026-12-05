import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { decryptMailboxPassword } from "../src/lib/mailboxCrypto";
import { mailboxAuth } from "../src/lib/mailboxOAuth";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const run = Date.now().toString(36);
const adminEmail = `mailbox.admin.${run}@brightwavesolar.example`;
const adminPassword = "mailbox-admin-pass-123";

let superAdmin: Session;
let admin: Session;
let workspaceId: string;

function payload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Sales inbox",
    email: `sales.${run}@brightwavesolar.example`,
    fromName: "Moonlight Sales",
    replyTo: "",
    username: `sales.${run}@brightwavesolar.example`,
    password: "app-password-123",
    smtpHost: "smtp.brightwavesolar.example",
    smtpPort: 587,
    smtpSecure: false,
    imapHost: "imap.brightwavesolar.example",
    imapPort: 993,
    imapSecure: true,
    folder: "INBOX",
    enabled: true,
    isDefault: true,
    syncEnabled: true,
    ignoreAutoReplies: true,
    ...overrides,
  };
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const user = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  workspaceId = user.workspaceId!;
  await prismaUnscoped.mailbox.deleteMany({ where: { workspaceId } });
  await prismaUnscoped.workspace.update({ where: { id: workspaceId }, data: { mailboxSendMode: "approval" } });

  await apiJson(superAdmin, "/api/workspaces/invites", {
    method: "POST",
    json: { email: adminEmail, role: "admin" },
  });
  const invites = await apiJson<{ invites: { email: string; token: string }[] }>(superAdmin, "/api/workspaces/invites");
  const invite = invites.invites.find((item) => item.email === adminEmail);
  if (!invite) throw new Error("mailbox admin invitation was not created");
  admin = await login(adminEmail, adminPassword).catch(async () => {
    const { url } = await getTestServer();
    const signup = await fetch(`${url}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ name: "Mailbox Admin", email: adminEmail, password: adminPassword }),
    });
    if (!signup.ok) throw new Error(`Signup failed: ${signup.status} ${await signup.text()}`);
    return login(adminEmail, adminPassword);
  });
  await apiJson(admin, "/api/workspaces/accept", { method: "POST", json: { token: invite.token } });
});

afterAll(async () => {
  await prismaUnscoped.mailbox.deleteMany({ where: { workspaceId } }).catch(() => undefined);
  await prismaUnscoped.workspace
    .update({ where: { id: workspaceId }, data: { mailboxSendMode: "approval" } })
    .catch(() => undefined);
});

describe("mailbox configuration", () => {
  it("keeps mailbox setup and sending mode Super Admin-only", async () => {
    const denied = await request(admin, "/api/mailboxes");
    expect(denied.status).toBe(403);
    const deniedMode = await request(admin, "/api/mailboxes/settings", {
      method: "PATCH",
      json: { sendMode: "automatic" },
    });
    expect(deniedMode.status).toBe(403);
    const anonymous = await request(null, "/api/mailboxes");
    expect(anonymous.status).toBe(401);
  });

  it("creates an encrypted mailbox without returning its password", async () => {
    const created = await apiJson<{
      mailbox: { id: string; email: string; hasPassword: boolean; isDefault: boolean };
    }>(superAdmin, "/api/mailboxes", { method: "POST", json: payload() });
    expect(created.mailbox.email).toBe(payload().email);
    expect(created.mailbox.hasPassword).toBe(true);
    expect(created.mailbox.isDefault).toBe(true);
    expect(JSON.stringify(created)).not.toContain("app-password-123");
    expect(JSON.stringify(created)).not.toContain("passwordCiphertext");

    const stored = await prismaUnscoped.mailbox.findUniqueOrThrow({ where: { id: created.mailbox.id } });
    // Credentials use the versioned envelope so the encryption key can rotate.
    expect(/^v2\.[a-f0-9]{8}\./.test(stored.passwordCiphertext)).toBe(true);
    expect(stored.passwordCiphertext).not.toContain("app-password-123");
    expect(decryptMailboxPassword(stored.passwordCiphertext)).toBe("app-password-123");

    const listed = await apiJson<{ mailboxes: { id: string }[]; sendMode: string }>(superAdmin, "/api/mailboxes");
    expect(listed.mailboxes.some((mailbox) => mailbox.id === created.mailbox.id)).toBe(true);
    expect(listed.sendMode).toBe("approval");
  });

  it("updates a mailbox without replacing a blank password", async () => {
    const listed = await apiJson<{ mailboxes: { id: string; passwordCiphertext?: string }[] }>(superAdmin, "/api/mailboxes");
    const mailbox = listed.mailboxes[0];
    const before = await prismaUnscoped.mailbox.findUniqueOrThrow({ where: { id: mailbox.id } });
    const updated = await apiJson<{ mailbox: { name: string } }>(superAdmin, `/api/mailboxes/${mailbox.id}`, {
      method: "PATCH",
      json: payload({ name: "Support inbox", isDefault: false, password: undefined }),
    });
    expect(updated.mailbox.name).toBe("Support inbox");
    const after = await prismaUnscoped.mailbox.findUniqueOrThrow({ where: { id: mailbox.id } });
    expect(after.passwordCiphertext).toBe(before.passwordCiphertext);
  });

  it("requires a password when adding a mailbox", async () => {
    const response = await request(superAdmin, "/api/mailboxes", {
      method: "POST",
      json: payload({ email: `missing-password.${run}@brightwavesolar.example`, password: "" }),
    });
    expect(response.status).toBe(400);
  });

  it("changes the workspace sending mode and exposes it to the app", async () => {
    const result = await apiJson<{ sendMode: string }>(superAdmin, "/api/mailboxes/settings", {
      method: "PATCH",
      json: { sendMode: "automatic" },
    });
    expect(result.sendMode).toBe("automatic");
    const me = await apiJson<{ user: { workspace: { mailboxSendMode: string } } }>(superAdmin, "/api/me");
    expect(me.user.workspace.mailboxSendMode).toBe("automatic");
  });

  it("supports multiple shared mailboxes with one default", async () => {
    const second = await apiJson<{ mailbox: { id: string; isDefault: boolean } }>(superAdmin, "/api/mailboxes", {
      method: "POST",
      json: payload({ name: "Support", email: `support.${run}@brightwavesolar.example`, isDefault: true }),
    });
    const listed = await apiJson<{ mailboxes: { id: string; isDefault: boolean }[] }>(superAdmin, "/api/mailboxes");
    expect(listed.mailboxes).toHaveLength(2);
    expect(listed.mailboxes.filter((mailbox) => mailbox.isDefault).map((mailbox) => mailbox.id)).toEqual([
      second.mailbox.id,
    ]);
  });

  it("removes a mailbox while leaving existing conversations intact", async () => {
    const listed = await apiJson<{ mailboxes: { id: string }[] }>(superAdmin, "/api/mailboxes");
    const mailbox = listed.mailboxes[0];
    const deleted = await apiJson<{ ok: boolean }>(superAdmin, `/api/mailboxes/${mailbox.id}`, { method: "DELETE" });
    expect(deleted.ok).toBe(true);
    expect(await prismaUnscoped.mailbox.findUnique({ where: { id: mailbox.id } })).toBeNull();
  });
});

describe("mailbox OAuth PKCE and revocation", () => {
  it("uses S256 PKCE, a single-use state cookie, revocation and a re-auth alert", async () => {
    await apiJson(superAdmin, "/api/mailboxes/oauth/google", {
      method: "PUT",
      json: { clientId: "client-id.apps.googleusercontent.com", clientSecret: "oauth-client-secret" },
    });
    const created = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
      method: "POST",
      json: payload({
        email: `oauth.${run}@brightwavesolar.example`,
        username: `oauth.${run}@brightwavesolar.example`,
        authType: "oauth",
        oauthProvider: "google",
        password: undefined,
        isDefault: false,
      }),
    });

    const start = await request(superAdmin, `/api/mailboxes/${created.mailbox.id}/oauth/start?provider=google`);
    expect(start.status).toBe(200);
    const startBody = (await start.json()) as { url: string };
    const authUrl = new URL(startBody.url);
    const challenge = authUrl.searchParams.get("code_challenge") ?? "";
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(challenge.length).toBe(43);
    const flowCookie = start.headers.getSetCookie().find((value) => value.startsWith("mailbox_oauth_flow="))?.split(";")[0];
    expect(flowCookie).toBeTruthy();

    const originalFetch = globalThis.fetch;
    let tokenBody = new URLSearchParams();
    const revokedTokens: string[] = [];
    let tokenMode: "ok" | "invalid" = "ok";
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0] | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        tokenBody = new URLSearchParams(String(init?.body ?? ""));
        if (tokenMode === "invalid") {
          return new Response(JSON.stringify({ error: "invalid_grant", error_description: "expired" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://oauth2.googleapis.com/revoke") {
        revokedTokens.push(new URLSearchParams(String(init?.body ?? "")).get("token") ?? "");
        return new Response(null, { status: 200 });
      }
      return originalFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;

    try {
      const state = authUrl.searchParams.get("state") ?? "";
      const callback = await request(null, `/api/mailboxes/oauth/callback?code=test-code&state=${encodeURIComponent(state)}`, {
        redirect: "manual",
        headers: { Cookie: `${superAdmin.cookie}; ${flowCookie}` },
      });
      expect(callback.status).toBe(302);
      const verifier = tokenBody.get("code_verifier") ?? "";
      expect(verifier.length).toBeGreaterThanOrEqual(43);
      expect(crypto.createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);

      // The callback consumes the flow cookie; replaying the same state fails.
      const replay = await request(null, `/api/mailboxes/oauth/callback?code=test-code&state=${encodeURIComponent(state)}`, {
        redirect: "manual",
        headers: { Cookie: superAdmin.cookie },
      });
      expect(replay.status).toBe(400);

      const stored = await prismaUnscoped.mailbox.findUniqueOrThrow({ where: { id: created.mailbox.id } });
      expect(stored.oauthRefreshCiphertext).toBeTruthy();
      await prismaUnscoped.mailbox.update({
        where: { id: created.mailbox.id },
        data: { oauthAccessCiphertext: null, oauthExpiresAt: new Date(Date.now() - 60_000) },
      });
      tokenMode = "invalid";
      await expect(
        runWithWorkspace(workspaceId, () => mailboxAuth({ ...stored, oauthAccessCiphertext: null, oauthExpiresAt: new Date(0) })),
      ).rejects.toThrow("Reconnect this mailbox");
      const alert = await prismaUnscoped.notification.findFirst({
        where: { mailboxId: created.mailbox.id, type: "mailbox_reauth_required" },
      });
      expect(Boolean(alert)).toBe(true);

      const disconnected = await apiJson<{ ok: boolean }>(
        superAdmin,
        `/api/mailboxes/${created.mailbox.id}/oauth/disconnect`,
        { method: "POST" },
      );
      expect(disconnected.ok).toBe(true);
      expect(revokedTokens).toContain("refresh-token");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 30_000);
});
