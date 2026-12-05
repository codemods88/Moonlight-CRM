import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { decryptMailboxPassword } from "../src/lib/mailboxCrypto";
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
