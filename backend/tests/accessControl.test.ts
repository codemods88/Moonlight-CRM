import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import { prismaUnscoped } from "../src/lib/prisma";
import { apiJson, getTestServer, login, markEmailVerified, ORIGIN, request, type Session } from "./helpers";

const DANA = "dana.whitfield@brightwavesolar.example";
const unique = Date.now().toString(36);
const memberEmail = `access.qa.${unique}@brightwavesolar.example`;
const memberPassword = "demo-pass-123";

let dana: Session;
let member: Session;
let memberId = "";
let inviteRawToken = "";
let danaContactId = "";
let memberContactId = "";

function base32Decode(value: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of value.replace(/=+$/g, "").toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) continue;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totp(secret: string): string {
  const counter = Math.floor(Date.now() / 30_000);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", base32Decode(secret)).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const value = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(value % 1_000_000).padStart(6, "0");
}

async function rawAuth(path: string, cookie: string, body: unknown): Promise<Response> {
  const { url } = await getTestServer();
  return fetch(`${url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
    body: JSON.stringify(body),
  });
}

async function signup(name: string, email: string, password: string): Promise<Session> {
  const { url } = await getTestServer();
  const response = await fetch(`${url}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name, email, password }),
  });
  expect(response.status).toBe(200);
  await markEmailVerified(email);
  return login(email, password);
}

beforeAll(async () => {
  dana = await login(DANA);
  const created = await apiJson<{ invite: { token: string } }>(dana, "/api/workspaces/invites", {
    method: "POST",
    json: {
      email: memberEmail,
      role: "member",
      permissions: ["records.read", "api_keys.manage"],
      dataScope: "own",
    },
  });
  inviteRawToken = created.invite.token;
  member = await signup("Access QA", memberEmail, memberPassword);
  await apiJson(member, "/api/workspaces/accept", {
    method: "POST",
    json: { token: created.invite.token },
  });
  memberId = member.userId;
  // Keep share permission but only own-record scope, so the read-only
  // re-share guard is tested instead of the route permission gate.
  await apiJson(dana, `/api/settings/users/${memberId}`, {
    method: "PATCH",
    json: { permissions: ["records.read", "records.share", "api_keys.manage"] },
  });

  const danaContact = await apiJson<{ record: { id: string } }>(dana, "/api/contacts", {
    method: "POST",
    json: {
      firstName: "Dana",
      lastName: `Private${unique}`,
      email: `dana.private.${unique}@inbox.example`,
      ownerId: dana.userId,
    },
  });
  danaContactId = danaContact.record.id;
  const memberContact = await apiJson<{ record: { id: string } }>(dana, "/api/contacts", {
    method: "POST",
    json: {
      firstName: "Owned",
      lastName: `Access${unique}`,
      email: `owned.access.${unique}@inbox.example`,
      ownerId: member.userId,
    },
  });
  memberContactId = memberContact.record.id;
});

afterAll(async () => {
  if (danaContactId) await request(dana, `/api/contacts/${danaContactId}`, { method: "DELETE" }).catch(() => undefined);
  if (memberContactId) await request(dana, `/api/contacts/${memberContactId}`, { method: "DELETE" }).catch(() => undefined);
  await request(dana, `/api/settings/users/${memberId}`, { method: "DELETE" }).catch(() => undefined);
});

describe("access control", () => {
  it("stores invitation tokens as hashes, not plaintext links", async () => {
    const invite = await prismaUnscoped.workspaceInvite.findFirstOrThrow({
      where: { email: memberEmail },
      select: { token: true },
    });
    expect(invite.token).not.toBe(inviteRawToken);
    expect(invite.token).toHaveLength(64);
  });

  it("applies explicit per-user permissions and own-record scope", async () => {
    const list = await apiJson<{ rows: { id: string }[] }>(member, "/api/contacts?pageSize=100");
    expect(list.rows.some((record) => record.id === memberContactId)).toBe(true);
    expect(list.rows.some((record) => record.id === danaContactId)).toBe(false);

    const write = await request(member, "/api/contacts", {
      method: "POST",
      json: { firstName: "Nope", lastName: "Nope", email: `nope.${unique}@inbox.example` },
    });
    expect(write.status).toBe(403);
  });

  it("grants read access to one shared record without widening the whole scope", async () => {
    const before = await request(member, `/api/contacts/${danaContactId}`);
    expect(before.status).toBe(404);

    const share = await apiJson<{ share: { id: string } }>(dana, `/api/records/contact/${danaContactId}/shares`, {
      method: "POST",
      json: { userId: memberId, level: "read" },
    });
    const after = await request(member, `/api/contacts/${danaContactId}`);
    expect(after.status).toBe(200);

    const reshare = await request(member, `/api/records/contact/${danaContactId}/shares`, {
      method: "POST",
      json: { userId: dana.userId, level: "read" },
    });
    expect(reshare.status).toBe(403);

    await apiJson(dana, `/api/records/contact/${danaContactId}/shares/${share.share.id}`, { method: "DELETE" });
    const revoked = await request(member, `/api/contacts/${danaContactId}`);
    expect(revoked.status).toBe(404);
  });

  it("creates, uses, restricts and revokes a scoped API key", async () => {
    const created = await apiJson<{ key: { id: string }; token: string }>(member, "/api/api-keys", {
      method: "POST",
      json: { name: "Read-only QA", scopes: ["records.read"], expiresInDays: 30 },
    });
    const stored = await prismaUnscoped.apiKey.findUniqueOrThrow({ where: { id: created.key.id } });
    expect(stored.secretHash).not.toBe(created.token);
    const listing = await apiJson<{ keys: { id: string; token?: string }[] }>(member, "/api/api-keys");
    expect(listing.keys.find((key) => key.id === created.key.id)?.token).toBeUndefined();

    const { url } = await getTestServer();
    const auth = { Authorization: `Bearer ${created.token}` };

    const read = await fetch(`${url}/api/contacts`, { headers: auth });
    expect(read.status).toBe(200);
    const write = await fetch(`${url}/api/contacts`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ firstName: "API", lastName: "Nope", email: `api.nope.${unique}@inbox.example` }),
    });
    expect(write.status).toBe(403);
    const settings = await fetch(`${url}/api/settings`, { headers: auth });
    expect(settings.status).toBe(403);

    const revoke = await apiJson<{ ok: boolean }>(member, `/api/api-keys/${created.key.id}`, { method: "DELETE" });
    expect(revoke.ok).toBe(true);
    const after = await fetch(`${url}/api/contacts`, { headers: auth });
    expect(after.status).toBe(401);
  });

  it("keeps the Super Admin boundary and active-account invariant", async () => {
    const second = await apiJson<{ invite: { token: string } }>(dana, "/api/workspaces/invites", {
      method: "POST",
      json: { email: `second.super.${unique}@brightwavesolar.example`, role: "admin" },
    });
    const secondUser = await signup("Second Super", `second.super.${unique}@brightwavesolar.example`, memberPassword);
    await apiJson(secondUser, "/api/workspaces/accept", { method: "POST", json: { token: second.invite.token } });
    await apiJson(dana, `/api/settings/users/${secondUser.userId}`, {
      method: "PATCH",
      json: { role: "super_admin" },
    });
    await apiJson(dana, `/api/settings/users/${secondUser.userId}`, {
      method: "PATCH",
      json: { disabled: true },
    });

    const demote = await request(dana, `/api/settings/users/${dana.userId}`, {
      method: "PATCH",
      json: { role: "admin" },
    });
    expect(demote.status).toBe(400);

    await apiJson(dana, `/api/settings/users/${secondUser.userId}`, { method: "DELETE" });
  });

  it("blocks an admin without MFA when the workspace policy requires it", async () => {
    const invite = await apiJson<{ invite: { token: string } }>(dana, "/api/workspaces/invites", {
      method: "POST",
      json: { email: `mfa.admin.${unique}@brightwavesolar.example`, role: "admin" },
    });
    const admin = await signup("MFA Admin", `mfa.admin.${unique}@brightwavesolar.example`, memberPassword);
    await apiJson(admin, "/api/workspaces/accept", { method: "POST", json: { token: invite.invite.token } });

    const deniedSuper = await request(admin, `/api/settings/users/${dana.userId}`, {
      method: "PATCH",
      json: { role: "member" },
    });
    expect(deniedSuper.status).toBe(403);
    const deniedSignOut = await request(admin, `/api/settings/users/${dana.userId}/sign-out`, {
      method: "POST",
      json: {},
    });
    expect(deniedSignOut.status).toBe(403);

    const owner = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: dana.userId } });
    const unsafePolicy = await request(dana, "/api/settings/workspace", {
      method: "PATCH",
      json: { requireMfaForAdmins: true },
    });
    expect(unsafePolicy.status).toBe(400);
    await prismaUnscoped.workspace.update({
      where: { id: owner.workspaceId! },
      data: { requireMfaForAdmins: true },
    });
    const blocked = await request(admin, "/api/contacts");
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code?: string }).code).toBe("MFA_REQUIRED");
    const me = await apiJson<{ user: { mfaRequired: boolean } }>(admin, "/api/me");
    expect(me.user.mfaRequired).toBe(true);
    const settings = await request(admin, "/api/settings");
    expect(settings.status).toBe(200);
    const settingsPayload = (await settings.json()) as {
      auditLogs?: unknown;
      permissionCatalog?: unknown;
      canManage?: boolean;
      canAudit?: boolean;
      users: Record<string, unknown>[];
    };
    expect(settingsPayload.auditLogs).toBeUndefined();
    expect(settingsPayload.permissionCatalog).toBeUndefined();
    expect(settingsPayload.canManage).toBe(false);
    expect(settingsPayload.canAudit).toBe(false);
    expect(
      settingsPayload.users.every(
        (user) =>
          !("permissions" in user) &&
          !("effectivePermissions" in user) &&
          !("dataScope" in user),
      ),
    ).toBe(true);

    await prismaUnscoped.workspace.update({
      where: { id: owner.workspaceId! },
      data: { requireMfaForAdmins: false },
    });

    await apiJson(dana, `/api/settings/users/${memberId}`, {
      method: "PATCH",
      json: { permissions: ["records.read", "api_keys.manage", "users.manage"] },
    });
    const managerDenied = await request(member, `/api/settings/users/${admin.userId}`, {
      method: "PATCH",
      json: { disabled: true },
    });
    expect(managerDenied.status).toBe(403);
    const managerSignOutDenied = await request(member, `/api/settings/users/${admin.userId}/sign-out`, {
      method: "POST",
      json: {},
    });
    expect(managerSignOutDenied.status).toBe(403);

    await apiJson(dana, `/api/settings/users/${admin.userId}`, { method: "DELETE" });
  });

  it("limits ticket summary counts to the visible team scope", async () => {
    const owner = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: dana.userId },
      select: { workspaceId: true },
    });
    if (!owner.workspaceId) throw new Error("The seeded owner has no workspace.");
    const original = await prismaUnscoped.user.findUniqueOrThrow({
      where: { id: memberId },
      select: { teamId: true, dataScope: true },
    });
    const namePrefix = `Summary team scope ${unique}`;
    const team = await prismaUnscoped.team.create({
      data: { workspaceId: owner.workspaceId, name: `Summary team ${unique}` },
    });

    try {
      const before = await apiJson<{
        counts: { all: number; mine: number; open: number; closed: number; highPriority: number };
      }>(member, "/api/tickets/summary");
      await prismaUnscoped.ticket.createMany({
        data: [
          {
            workspaceId: owner.workspaceId,
            name: `${namePrefix} member`,
            status: "New",
            priority: "High",
            ownerId: member.userId,
            source: "Form",
            category: "General inquiry",
          },
          {
            workspaceId: owner.workspaceId,
            name: `${namePrefix} owner`,
            status: "New",
            priority: "High",
            ownerId: dana.userId,
            source: "Form",
            category: "General inquiry",
          },
        ],
      });
      await prismaUnscoped.user.update({
        where: { id: memberId },
        data: { teamId: team.id, dataScope: "team" },
      });

      const summary = await apiJson<{
        counts: { all: number; mine: number; open: number; closed: number; highPriority: number };
      }>(member, "/api/tickets/summary");
      expect(summary.counts.all).toBe(before.counts.all + 1);
      expect(summary.counts.mine).toBe(before.counts.mine + 1);
      expect(summary.counts.open).toBe(before.counts.open + 1);
      expect(summary.counts.closed).toBe(before.counts.closed);
      expect(summary.counts.highPriority).toBe(before.counts.highPriority + 1);
    } finally {
      await prismaUnscoped.ticket.deleteMany({ where: { name: { startsWith: namePrefix } } });
      await prismaUnscoped.user.update({
        where: { id: memberId },
        data: { teamId: original.teamId, dataScope: original.dataScope },
      });
      await prismaUnscoped.team.delete({ where: { id: team.id } });
    }
  });

  it("enables TOTP, challenges the next sign-in and accepts a backup code", async () => {
    const secretSession = await login(DANA);
    const enabled = await rawAuth("/api/auth/two-factor/enable", secretSession.cookie, {
      password: "hubspot-demo",
      method: "totp",
    });
    expect(enabled.status).toBe(200);
    const setup = (await enabled.json()) as { totpURI: string; backupCodes: string[] };
    const secret = new URL(setup.totpURI).searchParams.get("secret");
    if (!secret) throw new Error("missing TOTP secret");

    const verified = await rawAuth("/api/auth/two-factor/verify-totp", secretSession.cookie, { code: totp(secret) });
    expect(verified.status).toBe(200);

    const { url } = await getTestServer();
    const signIn = await fetch(`${url}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email: DANA, password: "hubspot-demo" }),
    });
    expect(signIn.status).toBe(200);
    const challenge = (await signIn.json()) as { twoFactorRedirect?: boolean };
    expect(challenge.twoFactorRedirect).toBe(true);
    const challengeCookie = signIn.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
    const challengeVerified = await rawAuth("/api/auth/two-factor/verify-backup-code", challengeCookie, {
      code: setup.backupCodes[0],
    });
    expect(challengeVerified.status).toBe(200);

    const row = await prismaUnscoped.user.findUnique({ where: { id: dana.userId }, select: { twoFactorEnabled: true } });
    expect(row?.twoFactorEnabled).toBe(true);
  });
});
