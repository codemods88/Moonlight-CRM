import { EventEmitter } from "node:events";
import { beforeAll, describe, expect, it } from "bun:test";
import { prismaUnscoped } from "../src/lib/prisma";
import {
  buildDraftRaw,
  pushPendingDrafts,
  type DraftAttachment,
} from "../src/services/mailboxDrafts";
import { createIdleSignal, runIdleSession, type IdleConnection } from "../src/services/mailboxIdle";
import { getTestServer } from "./helpers";

const run = Date.now().toString(36);
let sequence = 0;

beforeAll(async () => {
  await getTestServer();
});

async function createMailbox(label: string) {
  const workspace = await prismaUnscoped.workspace.findFirstOrThrow();
  const local = `draft-${label}-${run}-${sequence++}`;
  return prismaUnscoped.mailbox.create({
    data: {
      workspaceId: workspace.id,
      name: `Draft ${label}`,
      email: `${local}@brightwavesolar.example`,
      fromName: "Draft Test",
      username: `${local}@brightwavesolar.example`,
      passwordCiphertext: "not-used-in-tests",
      smtpHost: "smtp.brightwavesolar.example",
      imapHost: "imap.brightwavesolar.example",
      draftsFolder: "Drafts",
      folder: "INBOX",
    },
  });
}

async function createDraft(
  mailbox: { id: string; workspaceId: string },
  subject: string,
  extra: { dedupeKey?: string; body?: string } = {},
) {
  return prismaUnscoped.emailOutbox.create({
    data: {
      workspaceId: mailbox.workspaceId,
      mailboxId: mailbox.id,
      toEmail: "recipient@example.com",
      ccEmails: JSON.stringify(["cc@example.com"]),
      bccEmails: JSON.stringify(["bcc@example.com"]),
      subject,
      body: extra.body ?? "Draft body",
      status: "draft",
      kind: "draft",
      dedupeKey: extra.dedupeKey ?? null,
      createdById: null,
    },
  });
}

type Appended = { path: string; content: string; flags: string[]; date?: Date };

class FakeDraftClient {
  appended: Appended[] = [];
  deleted: { uid: string }[] = [];
  uid = 100;

  async list() {
    return [{ path: "Drafts", specialUse: "\\Drafts", name: "Drafts" }];
  }

  async append(path: string, content: Buffer | Uint8Array | string, flags: string[], date?: Date) {
    const text = Buffer.isBuffer(content) ? content.toString("utf8") : String(content);
    if (text.includes("FAIL")) throw new Error("append failed");
    this.appended.push({ path, content: text, flags, date });
    this.uid += 1;
    return { destination: path, uid: this.uid, uidValidity: 77n };
  }

  async messageDelete(range: { uid: string }) {
    this.deleted.push({ uid: range.uid });
    return true;
  }

  async getMailboxLock(_path: string) {
    return { release: () => undefined };
  }
}

class FakeIdleConnection extends EventEmitter implements IdleConnection {
  connected = false;
  opened: string[] = [];
  loggedOut = false;
  private settleIdle: (() => void) | null = null;

  async connect() {
    this.connected = true;
  }

  async mailboxOpen(path: string) {
    this.opened.push(path);
    return { path, exists: 0 };
  }

  idle() {
    return new Promise<unknown>((resolve) => {
      this.settleIdle = () => resolve(undefined);
    });
  }

  async logout() {
    this.loggedOut = true;
    this.settleIdle?.();
    return undefined;
  }

  on(event: "exists" | "error" | "close", listener: (...args: unknown[]) => void) {
    return super.on(event, listener);
  }

  removeListener(event: "exists" | "error" | "close", listener: (...args: unknown[]) => void) {
    return super.removeListener(event, listener);
  }
}

describe("IMAP IDLE session", () => {
  it("coalesces exists notifications and logs out cleanly when stopped", async () => {
    const connection = new FakeIdleConnection();
    const seen: number[] = [];
    const controller = createIdleSignal();
    const session = runIdleSession(connection, {
      folder: "INBOX",
      debounceMs: 20,
      maxSessionMs: 5_000,
      signal: controller.signal,
      onExists: () => {
        seen.push(Date.now());
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 15));
    connection.emit("exists", { path: "INBOX", count: 1 });
    connection.emit("exists", { path: "INBOX", count: 2 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(connection.connected).toBe(true);
    expect(connection.opened).toEqual(["INBOX"]);
    expect(seen).toHaveLength(1);

    controller.abort();
    await session;
    expect(connection.loggedOut).toBe(true);
    connection.emit("exists", { path: "INBOX", count: 3 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(seen).toHaveLength(1);
  });
});

describe("draft push-back", () => {
  it("builds RFC822 with headers and skips quarantined attachments", async () => {
    const mailbox = await createMailbox("raw");
    const draft = await createDraft(mailbox, "Draft subject");
    const attachments: DraftAttachment[] = [
      {
        filename: "clean.txt",
        contentType: "text/plain",
        content: Buffer.from("clean"),
        scanStatus: "clean",
      },
      {
        filename: "blocked.exe",
        contentType: "application/octet-stream",
        content: Buffer.from("blocked"),
        scanStatus: "quarantined",
      },
    ];
    const raw = (await buildDraftRaw(mailbox, draft, attachments)).toString("utf8");
    expect(raw).toContain("Subject: Draft subject");
    expect(raw).toContain("X-Moonlight-Draft: 1");
    expect(raw).toMatch(/Message-ID: <[^>]+@brightwavesolar\.example>/);
    expect(raw).toContain("clean.txt");
    expect(raw).not.toContain("blocked.exe");
  });

  it("appends with the Draft flag, persists UID metadata and replaces an edited draft", async () => {
    const mailbox = await createMailbox("push");
    const draft = await createDraft(mailbox, "First version");
    const client = new FakeDraftClient();
    const buildRaw = async (_mailbox: unknown, row: { subject: string }) =>
      Buffer.from(`raw:${row.subject}`);

    const first = await pushPendingDrafts(mailbox, client as never, { buildRaw });
    expect(first).toEqual({ pushed: 1, skipped: 0, errors: 0 });
    const afterFirst = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: draft.id } });
    expect(afterFirst.imapDraftUid).toBe(101);
    expect(afterFirst.imapDraftFolder).toBe("Drafts");
    expect(afterFirst.imapDraftUidValidity).toBe("77");
    expect(afterFirst.imapDraftSyncedAt).not.toBeNull();
    expect(afterFirst.rfcMessageId).toContain("@brightwavesolar.example>");
    expect(client.appended[0]?.flags).toEqual(["\\Draft"]);
    expect(client.appended[0]?.path).toBe("Drafts");

    await prismaUnscoped.emailOutbox.update({
      where: { id: draft.id },
      data: { subject: "Second version", body: "Updated body" },
    });
    const second = await pushPendingDrafts(mailbox, client as never, { buildRaw });
    expect(second.pushed).toBe(1);
    expect(client.appended).toHaveLength(2);
    expect(client.deleted).toEqual([{ uid: "101" }]);
    const afterSecond = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: draft.id } });
    expect(afterSecond.imapDraftUid).toBe(102);

    const unchanged = await pushPendingDrafts(mailbox, client as never, { buildRaw });
    expect(unchanged).toEqual({ pushed: 0, skipped: 0, errors: 0 });
    expect(client.appended).toHaveLength(2);
  });

  it("marks an untouched imported draft as reconciled instead of appending a duplicate", async () => {
    const mailbox = await createMailbox("imported");
    const draft = await createDraft(mailbox, "Imported draft", {
      dedupeKey: "imap-draft:<imported@example.com>",
    });
    const client = new FakeDraftClient();
    const result = await pushPendingDrafts(mailbox, client as never, {
      buildRaw: async () => Buffer.from("raw"),
    });
    expect(result).toEqual({ pushed: 0, skipped: 1, errors: 0 });
    expect(client.appended).toHaveLength(0);
    const row = await prismaUnscoped.emailOutbox.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.imapDraftSyncedAt).not.toBeNull();
  });

  it("continues after one draft fails to append", async () => {
    const mailbox = await createMailbox("failure");
    await createDraft(mailbox, "FAIL one");
    await createDraft(mailbox, "Works two");
    const client = new FakeDraftClient();
    const result = await pushPendingDrafts(mailbox, client as never, {
      buildRaw: async (_mailbox: unknown, row: { subject: string }) => Buffer.from(row.subject),
    });
    expect(result.pushed).toBe(1);
    expect(result.errors).toBe(1);
    expect(client.appended).toHaveLength(1);
  });
});
