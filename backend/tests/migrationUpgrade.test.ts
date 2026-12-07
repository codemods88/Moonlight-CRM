import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const sourceMigrations = join(root, "backend", "prisma", "migrations");
const platformMigration = "20261205180000_mailbox_platform";
const opsMigration = "20261205230000_mailbox_ops";
const spamMigration = "20261206010000_mailbox_spam_idle_export";
const tempDir = mkdtempSync(join(tmpdir(), "moonlight-upgrade-"));
const dbPath = join(tempDir, "upgrade.db");
const schemaPath = join(tempDir, "schema.prisma");
const migrationsDir = join(tempDir, "migrations");

async function deploy(): Promise<void> {
  const proc = Bun.spawn(
    [process.execPath, "scripts/prisma-cli.ts", "migrate", "deploy", "--schema", schemaPath],
    {
      cwd: root,
      env: { ...process.env, DATABASE_URL: `file:${dbPath}` },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`Migration failed:\n${stdout}\n${stderr}`);
}

/** Recreates the database exactly as it stood before the mailbox platform shipped. */
function preparePreviousRelease(): void {
  cpSync(sourceMigrations, migrationsDir, {
    recursive: true,
    filter: (source) =>
      !source.includes(platformMigration) &&
      !source.includes(opsMigration) &&
      !source.includes(spamMigration),
  });
  copyFileSync(join(root, "backend", "prisma", "schema.prisma"), schemaPath);
}

function addPlatformMigration(): void {
  cpSync(join(sourceMigrations, platformMigration), join(migrationsDir, platformMigration), {
    recursive: true,
  });
}

function addOpsMigration(): void {
  cpSync(join(sourceMigrations, opsMigration), join(migrationsDir, opsMigration), {
    recursive: true,
  });
}

function addSpamMigration(): void {
  cpSync(join(sourceMigrations, spamMigration), join(migrationsDir, spamMigration), {
    recursive: true,
  });
}

/** Inserts data using only columns that existed before the platform migration. */
function seedPreviousRelease(): void {
  const db = new Database(dbPath);
  db.exec(`
    INSERT INTO Workspace (id, name, slug, currency, brandColor, updatedAt)
      VALUES ('w-upgrade', 'Legacy Workspace', 'legacy', 'EUR', '#123456', CURRENT_TIMESTAMP);
    INSERT INTO User (id, workspaceId, name, email, role, updatedAt)
      VALUES ('u-upgrade', 'w-upgrade', 'Legacy Owner', 'owner@legacy.test', 'super_admin', CURRENT_TIMESTAMP);
    INSERT INTO Mailbox (id, workspaceId, name, email, fromName, username, passwordCiphertext,
                         smtpHost, imapHost, isDefault, lastUid, uidValidity, updatedAt)
      VALUES ('m-upgrade', 'w-upgrade', 'Legacy inbox', 'support@legacy.test', 'Legacy',
              'support@legacy.test', 'v1.legacy.ciphertext', 'smtp.legacy.test', 'imap.legacy.test',
              1, 42, '777', CURRENT_TIMESTAMP);
    INSERT INTO Contact (id, workspaceId, firstName, lastName, email, ownerId, lifecycleStage,
                         leadStatus, city, updatedAt)
      VALUES ('c-upgrade', 'w-upgrade', 'Pat', 'Buyer', 'buyer@example.test', 'u-upgrade',
              'Lead', 'New', '', CURRENT_TIMESTAMP);
    INSERT INTO Conversation (id, workspaceId, subject, channel, contactId, mailboxId,
                              externalThreadId, lastMessageAt, updatedAt)
      VALUES ('conv-upgrade', 'w-upgrade', 'Legacy thread', 'email', 'c-upgrade', 'm-upgrade',
              '<legacy-thread@example.test>', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    INSERT INTO Message (id, workspaceId, conversationId, direction, kind, body, authorName,
                         subject, fromEmail, toEmail, externalId, createdAt)
      VALUES ('msg-upgrade', 'w-upgrade', 'conv-upgrade', 'inbound', 'email',
              'Legacy body with QUOKKAUPGRADE marker', 'Pat Buyer', 'Legacy thread',
              'buyer@example.test', 'support@legacy.test', '<legacy-1@example.test>', CURRENT_TIMESTAMP);
    INSERT INTO MailboxAttachment (id, workspaceId, messageId, filename, contentType, size, content)
      VALUES ('att-upgrade', 'w-upgrade', 'msg-upgrade', 'quote.pdf', 'application/pdf', 5,
              X'255044462D31');
    INSERT INTO EmailOutbox (id, workspaceId, toEmail, subject, body, status, kind, dedupeKey,
                             attempts, createdAt)
      VALUES ('out-upgrade', 'w-upgrade', 'buyer@example.test', 'Legacy queued mail', 'Hello',
              'queued', 'manual', 'legacy-dedupe-key', 2, CURRENT_TIMESTAMP);
    INSERT INTO MailboxAccess (id, workspaceId, mailboxId, userId, accessLevel, updatedAt)
      VALUES ('access-upgrade', 'w-upgrade', 'm-upgrade', 'u-upgrade', 'manage', CURRENT_TIMESTAMP);
  `);
  db.close();
}

function openUpgraded(): Database {
  return new Database(dbPath, { readonly: false });
}

describe("mailbox platform migration", () => {
  let db: Database;

  it("upgrades a populated database without losing mail or settings", async () => {
    preparePreviousRelease();
    await deploy();
    seedPreviousRelease();
    addPlatformMigration();
    await deploy();
    addOpsMigration();
    await deploy();
    addSpamMigration();
    await deploy();

    db = openUpgraded();
    const one = <T>(sql: string, ...params: string[]): T => db.query(sql).get(...params) as T;

    const workspace = one<{ name: string; currency: string; mailboxDefaultAccessLevel: string }>(
      "SELECT name, currency, mailboxDefaultAccessLevel FROM Workspace WHERE id = 'w-upgrade'",
    );
    expect(workspace.name).toBe("Legacy Workspace");
    expect(workspace.currency).toBe("EUR");
    expect(workspace.mailboxDefaultAccessLevel).toBe("none");

    const mailbox = one<{
      passwordCiphertext: string;
      authType: string;
      sentFolder: string;
      syncReadState: number;
      lastUid: number;
      uidValidity: string;
      spamThreshold: number;
      spamBlocklist: string | null;
    }>(
      "SELECT passwordCiphertext, authType, sentFolder, syncReadState, lastUid, uidValidity, spamThreshold, spamBlocklist FROM Mailbox WHERE id = 'm-upgrade'",
    );
    expect(mailbox.passwordCiphertext).toBe("v1.legacy.ciphertext");
    expect(mailbox.authType).toBe("password");
    expect(mailbox.sentFolder).toBe("Sent");
    expect(mailbox.syncReadState).toBe(1);
    expect(mailbox.lastUid).toBe(42);
    expect(mailbox.uidValidity).toBe("777");
    expect(mailbox.spamThreshold).toBe(6);
    expect(mailbox.spamBlocklist).toBeNull();

    const conversation = one<{ subject: string; externalThreadId: string; legalHold: number }>(
      "SELECT subject, externalThreadId, legalHold FROM Conversation WHERE id = 'conv-upgrade'",
    );
    expect(conversation.subject).toBe("Legacy thread");
    expect(conversation.externalThreadId).toBe("<legacy-thread@example.test>");
    expect(conversation.legalHold).toBe(0);

    const message = one<{
      body: string;
      seenAt: string | null;
      imapUid: number | null;
      spamStatus: string;
      spamScore: number;
      inboundAuth: string | null;
    }>("SELECT body, seenAt, imapUid, spamStatus, spamScore, inboundAuth FROM Message WHERE id = 'msg-upgrade'");
    expect(message.body).toContain("QUOKKAUPGRADE");
    expect(message.seenAt).toBeNull();
    expect(message.imapUid).toBeNull();
    expect(message.spamStatus).toBe("clean");
    expect(message.spamScore).toBe(0);
    expect(message.inboundAuth).toBeNull();

    const attachment = one<{ filename: string; content: Uint8Array; storageKey: string | null }>(
      "SELECT filename, content, storageKey FROM MailboxAttachment WHERE id = 'att-upgrade'",
    );
    expect(attachment.filename).toBe("quote.pdf");
    // Rebuilding the Message table must not cascade or drop attachment blobs.
    expect(Buffer.from(attachment.content).toString("latin1")).toBe("%PDF-1");
    expect(attachment.storageKey).toBeNull();

    const outbox = one<{
      dedupeKey: string;
      status: string;
      attempts: number;
      blockedReason: string | null;
      scheduledAt: string | null;
    }>("SELECT dedupeKey, status, attempts, blockedReason, scheduledAt FROM EmailOutbox WHERE id = 'out-upgrade'");
    expect(outbox.dedupeKey).toBe("legacy-dedupe-key");
    expect(outbox.status).toBe("queued");
    expect(outbox.attempts).toBe(2);
    expect(outbox.blockedReason).toBeNull();
    expect(outbox.scheduledAt).toBeNull();

    const mailboxOps = one<{ timezone: string; backfillDays: number | null }>(
      "SELECT timezone, backfillDays FROM Mailbox WHERE id = 'm-upgrade'",
    );
    expect(mailboxOps.timezone).toBe("UTC");
    expect(mailboxOps.backfillDays).toBeNull();

    const access = one<{ accessLevel: string; muteNotifications: number }>(
      "SELECT accessLevel, muteNotifications FROM MailboxAccess WHERE id = 'access-upgrade'",
    );
    expect(access.accessLevel).toBe("manage");
    expect(access.muteNotifications).toBe(0);

    // The full-text index is backfilled for mail that predates it.
    const hit = db.query("SELECT messageId FROM MessageFts WHERE MessageFts MATCH 'QUOKKAUPGRADE'").all();
    expect(hit.length).toBe(1);

    // And the triggers keep indexing new rows.
    db.exec(`
      INSERT INTO Message (id, workspaceId, conversationId, direction, kind, body, authorName)
        VALUES ('msg-new', 'w-upgrade', 'conv-upgrade', 'inbound', 'email', 'Indexed NARWHALNEW', 'Pat');
    `);
    const newHit = db.query("SELECT messageId FROM MessageFts WHERE MessageFts MATCH 'NARWHALNEW'").all();
    expect(newHit.length).toBe(1);

    // New tables are usable immediately after the upgrade.
    db.exec(`
      INSERT INTO MailboxFolder (id, workspaceId, mailboxId, name, kind, updatedAt)
        VALUES ('folder-upgrade', 'w-upgrade', 'm-upgrade', 'Sent', 'sent', CURRENT_TIMESTAMP);
      INSERT INTO EmailSuppression (id, workspaceId, email, reason, updatedAt)
        VALUES ('supp-upgrade', 'w-upgrade', 'bounced@example.test', 'bounce', CURRENT_TIMESTAMP);
    `);
    expect(
      db.query("SELECT name FROM MailboxFolder WHERE id = 'folder-upgrade'").get(),
    ).toEqual({ name: "Sent" });

    db.exec(`
      INSERT INTO EmailSendAttempt (id, workspaceId, outboxId, attempt, messageId)
        VALUES ('attempt-upgrade', 'w-upgrade', 'out-upgrade', 3, '<legacy-3@example.test>');
    `);
    expect(
      db.query("SELECT status FROM EmailSendAttempt WHERE id = 'attempt-upgrade'").get(),
    ).toEqual({ status: "started" });
  }, 120_000);

  afterAll(() => {
    db?.close();
    rmSync(tempDir, { recursive: true, force: true });
  });
});
