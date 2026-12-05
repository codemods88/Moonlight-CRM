import crypto from "node:crypto";
import { beforeAll, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { prismaUnscoped, runWithWorkspace } from "../src/lib/prisma";
import { getSessionUser, type AppEnv } from "../src/lib/http";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";
import mailboxExport from "../src/routes/mailboxExport";
import { buildMailboxExport, safeExportFilename } from "../src/services/mailboxExport";

const RUN = Date.now().toString(36);
const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";

let superAdmin: Session;
let member: Session;
let workspaceId: string;
let mailboxId: string;
let messageId: string;
let newerMessageId: string;
let quarantinedId: string;
let cleanBytes: Buffer;

function exportApp() {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    const session = await getSessionUser(c);
    c.set("sessionUser", session);
    if (session?.user.workspaceId) {
      return runWithWorkspace(session.user.workspaceId, next);
    }
    return next();
  });
  app.route("/api", mailboxExport);
  return app;
}

type ZipEntry = { name: string; data: Buffer; crc: number };

/** The export uses stored entries, so local headers can be read directly. */
function readZip(buffer: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const crc = buffer.readUInt32LE(offset + 14);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) throw new Error("Truncated ZIP entry.");
    entries.push({
      name: buffer.subarray(nameStart, nameStart + nameLength).toString("utf8"),
      data: buffer.subarray(dataStart, dataEnd),
      crc,
    });
    offset = dataEnd;
  }
  return entries;
}

async function createMailbox(label: string): Promise<string> {
  const local = `export-${label}-${RUN}`;
  const result = await apiJson<{ mailbox: { id: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: `Export ${label}`,
      email: `${local}@brightwavesolar.example`,
      fromName: "Export Test",
      replyTo: "",
      username: `${local}@brightwavesolar.example`,
      password: "app-password-123",
      smtpHost: "smtp.brightwavesolar.example",
      smtpPort: 587,
      smtpSecure: false,
      imapHost: "imap.brightwavesolar.example",
      imapPort: 993,
      imapSecure: true,
      folder: "INBOX",
    },
  });
  return result.mailbox.id;
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  const me = await prismaUnscoped.user.findUniqueOrThrow({ where: { id: superAdmin.userId } });
  workspaceId = me.workspaceId as string;
  await prismaUnscoped.workspace.update({
    where: { id: workspaceId },
    data: { mailboxDefaultAccessLevel: "none" },
  });
  member = await login("priya.raman@brightwavesolar.example");

  mailboxId = await createMailbox("main");
  const contact = await prismaUnscoped.contact.findFirstOrThrow({ where: { workspaceId } });
  const conversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "Mailbox export thread",
      channel: "email",
      status: "open",
      contactId: contact.id,
      mailboxId,
      lastMessageAt: new Date("2026-01-02T12:00:00Z"),
    },
  });

  const older = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: "inbound",
      kind: "email",
      body: "The older message",
      authorName: "Customer",
      subject: "First",
      fromEmail: "customer@example.com",
      toEmail: "support@brightwavesolar.example",
      ccEmails: JSON.stringify(["cc@example.com"]),
      bccEmails: JSON.stringify(["bcc@example.com"]),
      spamScore: 1,
      spamStatus: "clean",
      imapUid: 41,
      imapFolder: "INBOX",
      status: "sent",
      createdAt: new Date("2026-01-01T10:00:00Z"),
    },
  });
  messageId = older.id;
  const newer = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: conversation.id,
      direction: "outbound",
      kind: "email",
      body: "The newer reply",
      authorName: "Agent",
      subject: "Re: First",
      fromEmail: "support@brightwavesolar.example",
      toEmail: "customer@example.com",
      htmlBody: "<p>The newer reply</p>",
      legalHold: true,
      status: "sent",
      createdAt: new Date("2026-01-02T10:00:00Z"),
    },
  });
  newerMessageId = newer.id;

  cleanBytes = Buffer.from("clean attachment bytes", "utf8");
  await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: older.id,
      filename: "../invoice\r\n.pdf",
      contentType: "application/pdf",
      size: cleanBytes.length,
      content: new Uint8Array(cleanBytes),
      scanStatus: "clean",
    },
  });
  const quarantined = await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: older.id,
      filename: "virus.exe",
      contentType: "application/octet-stream",
      size: 12,
      content: Buffer.from("secret virus"),
      scanStatus: "quarantined",
      scanDetail: "EICAR test file",
      quarantinedAt: new Date(),
    },
  });
  quarantinedId = quarantined.id;

  // A second mailbox must never leak into this export.
  const otherMailboxId = await createMailbox("other");
  const otherConversation = await prismaUnscoped.conversation.create({
    data: {
      workspaceId,
      subject: "OTHER MAILBOX SECRET",
      channel: "email",
      contactId: contact.id,
      mailboxId: otherMailboxId,
      lastMessageAt: new Date(),
    },
  });
  const otherMessage = await prismaUnscoped.message.create({
    data: {
      workspaceId,
      conversationId: otherConversation.id,
      direction: "inbound",
      body: "OTHER MAILBOX SECRET BODY",
      authorName: "Other",
      status: "sent",
    },
  });
  await prismaUnscoped.mailboxAttachment.create({
    data: {
      workspaceId,
      messageId: otherMessage.id,
      filename: "other.txt",
      contentType: "text/plain",
      size: 12,
      content: Buffer.from("other secret"),
      scanStatus: "clean",
    },
  });
});

describe("mailbox-wide export", () => {
  it("is mounted on the real API", async () => {
    const response = await request(superAdmin, `/api/mailboxes/${mailboxId}/export`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("x-export-manifest-sha256")).toMatch(/^[a-f0-9]{64}$/);
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("streams manifest-first ZIP with clean attachments and no quarantine bytes", async () => {
    const app = exportApp();
    const response = await app.request(`/api/mailboxes/${mailboxId}/export`, {
      headers: { Cookie: superAdmin.cookie },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(
      /attachment; filename="moonlight-mailbox-export-main-.+-brightwavesolar\.example-\d{4}-\d{2}-\d{2}\.zip"/,
    );
    expect(response.headers.get("cache-control")).toContain("no-store");

    const zip = Buffer.from(await response.arrayBuffer());
    const entries = readZip(zip);
    expect(entries[0]?.name).toBe("manifest.json");

    const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocd).toBeGreaterThan(0);
    const entryCount = zip.readUInt16LE(eocd + 10);
    const directorySize = zip.readUInt32LE(eocd + 12);
    const directoryOffset = zip.readUInt32LE(eocd + 16);
    expect(entryCount).toBe(entries.length);
    expect(zip.readUInt32LE(directoryOffset)).toBe(0x02014b50);
    expect(directoryOffset + directorySize).toBe(eocd);
    expect(entries.some((entry) => entry.name === "conversations.json")).toBe(true);
    expect(entries.some((entry) => entry.name === "messages.json")).toBe(true);

    const manifest = JSON.parse(entries[0].data.toString("utf8")) as {
      format: string;
      version: number;
      mailbox: { id: string; email: string };
      counts: { conversations: number; messages: number; attachments: number; attachmentBytes: number; contacts: number };
      entries: {
        kind: string;
        path: string;
        id?: string;
        size?: number;
        sha256?: string | null;
        included?: boolean;
        detail?: string | null;
        scanStatus?: string;
      }[];
    };
    expect(manifest.format).toBe("moonlight-mailbox-export");
    expect(manifest.version).toBe(1);
    expect(manifest.mailbox.id).toBe(mailboxId);
    expect(manifest.counts).toEqual({
      conversations: 1,
      messages: 2,
      attachments: 2,
      attachmentBytes: cleanBytes.length,
      contacts: 1,
    });
    expect(response.headers.get("x-export-manifest-sha256")).toBe(
      crypto.createHash("sha256").update(entries[0].data).digest("hex"),
    );

    const clean = manifest.entries.find((entry) => entry.kind === "attachment" && entry.id !== quarantinedId);
    expect(clean).toBeTruthy();
    expect(clean?.included).toBe(true);
    expect(clean?.path).toMatch(/^attachments\/[A-Za-z0-9_-]+\/1-invoice_\.pdf$/);
    expect(clean?.path).not.toContain("..");
    expect(clean?.sha256).toBe(crypto.createHash("sha256").update(cleanBytes).digest("hex"));
    expect(clean?.size).toBe(cleanBytes.length);

    const quarantined = manifest.entries.find((entry) => entry.id === quarantinedId);
    expect(quarantined?.included).toBe(false);
    expect(quarantined?.scanStatus).toBe("quarantined");
    expect(quarantined?.detail).toBe("EICAR test file");

    const cleanEntry = entries.find((entry) => entry.name === clean?.path);
    expect(cleanEntry?.data.equals(cleanBytes)).toBe(true);
    expect(entries.some((entry) => entry.name.endsWith("virus.exe"))).toBe(false);
    expect(zip.includes(Buffer.from("secret virus"))).toBe(false);
    expect(zip.includes(Buffer.from("OTHER MAILBOX SECRET"))).toBe(false);

    const messages = JSON.parse(entries.find((entry) => entry.name === "messages.json")?.data.toString("utf8") ?? "[]") as {
      id: string;
      direction: string;
      ccEmails: string | null;
      bccEmails: string | null;
      legalHold: boolean;
      imapUid: number | null;
      spamStatus: string;
    }[];
    expect(messages.map((message) => message.id)).toEqual([messageId, newerMessageId]);
    expect(messages[0].ccEmails).toContain("cc@example.com");
    expect(messages[0].bccEmails).toContain("bcc@example.com");
    expect(messages[0].imapUid).toBe(41);
    expect(messages[0].spamStatus).toBe("clean");
    expect(messages[1].legalHold).toBe(true);
    expect(entries.filter((entry) => entry.name.startsWith("messages/")).length).toBe(2);

    const conversations = JSON.parse(
      entries.find((entry) => entry.name === "conversations.json")?.data.toString("utf8") ?? "[]",
    ) as { contact: { id: string; name: string; email: string } | null; messageIds: string[] }[];
    expect(conversations[0].contact?.id).toBeTruthy();
    expect(conversations[0].messageIds).toHaveLength(2);

    const audit = await prismaUnscoped.auditLog.findFirst({
      where: { workspaceId, action: "mailbox.exported", entityId: mailboxId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
  });

  it("refuses a member without manage access and an unknown mailbox", async () => {
    const app = exportApp();
    const denied = await app.request(`/api/mailboxes/${mailboxId}/export`, {
      headers: { Cookie: member.cookie },
    });
    expect([403, 404]).toContain(denied.status);

    const missing = await app.request("/api/mailboxes/does-not-exist/export", {
      headers: { Cookie: superAdmin.cookie },
    });
    expect(missing.status).toBe(404);
  });

  it("rejects an export over the configured message cap before streaming", async () => {
    await expect(
      runWithWorkspace(workspaceId, () =>
        buildMailboxExport(mailboxId, { workspaceId, limits: { messages: 1 } }),
      ),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("sanitizes attachment names to one safe path component", () => {
    expect(safeExportFilename("../../etc/passwd")).toBe("passwd");
    expect(safeExportFilename("..")).toBe("attachment");
    expect(safeExportFilename("a\u0000b\r\n.exe")).toBe("a_b_.exe");
  });
});
