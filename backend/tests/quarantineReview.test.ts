import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import { inspectAttachment } from "../src/services/attachmentStore";
import { apiJson, getTestServer, login, request, type Session } from "./helpers";

const SUPER_ADMIN = "dana.whitfield@brightwavesolar.example";
const MEMBER = "priya.raman@brightwavesolar.example";
const run = Date.now().toString(36);
let superAdmin: Session;
let member: Session;
let workspaceId: string;

const scanner = process.env.ATTACHMENT_SCANNER_COMMAND;

function restoreScanner() {
  if (scanner === undefined) delete process.env.ATTACHMENT_SCANNER_COMMAND;
  else process.env.ATTACHMENT_SCANNER_COMMAND = scanner;
}

async function createMailbox() {
  const local = `quarantine-${run}-${Math.random().toString(36).slice(2, 7)}`;
  const result = await apiJson<{ mailbox: { id: string; email: string } }>(superAdmin, "/api/mailboxes", {
    method: "POST",
    json: {
      name: "Quarantine inbox",
      email: `${local}@brightwavesolar.example`,
      fromName: "Quarantine",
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
      enabled: true,
      isDefault: false,
      syncEnabled: false,
    },
  });
  return result.mailbox;
}

async function createQuarantined(mailboxId: string, filename: string) {
  const outbox = await prismaUnscoped.emailOutbox.create({
    data: {
      workspaceId,
      mailboxId,
      toEmail: "buyer@example.com",
      subject: `Attachment review ${run}`,
      body: "See attached",
      kind: "manual",
    },
  });
  const content = Buffer.from("hello from quarantine test");
  return prismaUnscoped.emailOutboxAttachment.create({
    data: {
      workspaceId,
      outboxId: outbox.id,
      filename,
      contentType: "text/plain",
      size: content.length,
      content,
      scanStatus: "quarantined",
      scanDetail: "Flagged by test policy",
    },
  });
}

beforeAll(async () => {
  await getTestServer();
  superAdmin = await login(SUPER_ADMIN);
  member = await login(MEMBER);
  const me = await apiJson<{ user: { workspace: { id: string } } }>(superAdmin, "/api/me");
  workspaceId = me.user.workspace.id;
});

afterEach(() => {
  restoreScanner();
});

afterAll(async () => {
  await prismaUnscoped.emailOutboxAttachment.deleteMany({
    where: { workspaceId, filename: { startsWith: `quarantine-${run}` } },
  });
  await prismaUnscoped.emailOutbox.deleteMany({
    where: { workspaceId, subject: `Attachment review ${run}` },
  });
});

describe("attachment scanner hook", () => {
  it("keeps the built-in policy when no scanner is configured", () => {
    delete process.env.ATTACHMENT_SCANNER_COMMAND;
    expect(inspectAttachment("notes.txt", "text/plain", Buffer.from("hello")).status).toBe("clean");
    expect(inspectAttachment("invoice.exe", "text/plain", Buffer.from("hello")).status).toBe("quarantined");
  });

  it("uses exit 0 as clean, exit 1 as a detection, and fails closed on scanner errors", () => {
    process.env.ATTACHMENT_SCANNER_COMMAND = "/bin/true";
    expect(inspectAttachment("notes.txt", "text/plain", Buffer.from("hello"))).toEqual({
      status: "clean",
      detail: null,
    });

    process.env.ATTACHMENT_SCANNER_COMMAND = "/bin/false";
    const detected = inspectAttachment("notes.txt", "text/plain", Buffer.from("hello"));
    expect(detected.status).toBe("quarantined");
    expect(detected.detail).toContain("scanner");

    process.env.ATTACHMENT_SCANNER_COMMAND = "/definitely/not/a/scanner";
    expect(inspectAttachment("notes.txt", "text/plain", Buffer.from("hello")).status).toBe("quarantined");
  });

  it("never lets a clean external scan override the built-in block", () => {
    process.env.ATTACHMENT_SCANNER_COMMAND = "/bin/true";
    expect(inspectAttachment("payload.exe", "text/plain", Buffer.from("hello")).status).toBe("quarantined");
  });
});

describe("quarantine review", () => {
  it("lists quarantined metadata to managers and hides it from unassigned members", async () => {
    const mailbox = await createMailbox();
    const attachment = await createQuarantined(mailbox.id, `quarantine-${run}-list.txt`);

    const managerList = await apiJson<{ attachments: { id: string; filename: string }[] }>(
      superAdmin,
      "/api/attachment-quarantine",
    );
    expect(managerList.attachments.some((row) => row.id === attachment.id)).toBe(true);

    const memberList = await apiJson<{ attachments: { id: string }[] }>(member, "/api/attachment-quarantine");
    expect(memberList.attachments.some((row) => row.id === attachment.id)).toBe(false);
  });

  it("refuses release unless the rescan is clean, then releases and audits", async () => {
    const mailbox = await createMailbox();
    const attachment = await createQuarantined(mailbox.id, `quarantine-${run}-release.txt`);

    process.env.ATTACHMENT_SCANNER_COMMAND = "/bin/false";
    const blocked = await request(
      superAdmin,
      `/api/attachment-quarantine/outbox/${attachment.id}/release`,
      { method: "POST" },
    );
    expect(blocked.status).toBe(400);
    const still = await prismaUnscoped.emailOutboxAttachment.findUniqueOrThrow({
      where: { id: attachment.id },
    });
    expect(still.scanStatus).toBe("quarantined");

    process.env.ATTACHMENT_SCANNER_COMMAND = "/bin/true";
    const released = await request(
      superAdmin,
      `/api/attachment-quarantine/outbox/${attachment.id}/release`,
      { method: "POST" },
    );
    expect(released.status).toBe(200);
    const clean = await prismaUnscoped.emailOutboxAttachment.findUniqueOrThrow({
      where: { id: attachment.id },
    });
    expect(clean.scanStatus).toBe("clean");
    expect(clean.scanDetail).toBeNull();

    const audit = await prismaUnscoped.auditLog.findFirst({
      where: { action: "attachment.released", entityId: attachment.id },
    });
    expect(Boolean(audit)).toBe(true);
  });

  it("rejects and deletes the attachment for managers, and denies unassigned members", async () => {
    const mailbox = await createMailbox();
    const attachment = await createQuarantined(mailbox.id, `quarantine-${run}-reject.txt`);

    const denied = await request(
      member,
      `/api/attachment-quarantine/outbox/${attachment.id}/reject`,
      { method: "POST" },
    );
    expect(denied.status).toBe(404);

    const rejected = await request(
      superAdmin,
      `/api/attachment-quarantine/outbox/${attachment.id}/reject`,
      { method: "POST" },
    );
    expect(rejected.status).toBe(200);
    expect(
      await prismaUnscoped.emailOutboxAttachment.findUnique({ where: { id: attachment.id } }),
    ).toBeNull();
  });
});
