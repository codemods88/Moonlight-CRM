-- Mailbox platform: OAuth credentials, two-way folder sync, deliverability
-- guardrails, outbound attachments, routing/SLA, retention and storage.
-- Table redefinitions are Prisma's SQLite column-add path; FTS shadow tables
-- are unmanaged and must never be dropped by a migration.
-- AlterTable
ALTER TABLE "EmailOutbox" ADD COLUMN "blockedReason" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "fromEmail" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "htmlBody" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "ccEmails" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "bccEmails" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "emailSignature" TEXT;

-- CreateTable
CREATE TABLE "MailboxTeamAccess" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'view',
    "grantedById" TEXT,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MailboxTeamAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxTeamAccess_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxTeamAccess_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MailboxFolder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'custom',
    "uidValidity" TEXT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "lastSyncAt" DATETIME,
    "lastSyncError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MailboxFolder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxFolder_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MailboxOAuthApp" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretCiphertext" TEXT NOT NULL,
    "tenantId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MailboxOAuthApp_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EmailOutboxAttachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "outboxId" TEXT,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BLOB NOT NULL,
    "storageKey" TEXT,
    "sha256" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'clean',
    "scanDetail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailOutboxAttachment_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "EmailOutbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EmailOutboxAttachment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'manual',
    "scope" TEXT NOT NULL DEFAULT 'all',
    "detail" TEXT,
    "source" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "EmailSuppression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JobLease" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RealtimeEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "targetUserId" TEXT,
    "mailboxId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RealtimeEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "subject" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assigneeId" TEXT,
    "contactId" TEXT NOT NULL,
    "mailboxId" TEXT,
    "externalThreadId" TEXT,
    "unread" BOOLEAN NOT NULL DEFAULT false,
    "lastMessageAt" DATETIME NOT NULL,
    "firstResponseAt" DATETIME,
    "lastInboundAt" DATETIME,
    "slaDueAt" DATETIME,
    "slaBreachedAt" DATETIME,
    "slaNotifiedAt" DATETIME,
    "legalHold" BOOLEAN NOT NULL DEFAULT false,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Conversation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Conversation_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Conversation_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Conversation" ("assigneeId", "channel", "contactId", "createdAt", "externalThreadId", "id", "isSeed", "lastMessageAt", "mailboxId", "seedDate", "seedKey", "status", "subject", "unread", "updatedAt", "userModified", "workspaceId") SELECT "assigneeId", "channel", "contactId", "createdAt", "externalThreadId", "id", "isSeed", "lastMessageAt", "mailboxId", "seedDate", "seedKey", "status", "subject", "unread", "updatedAt", "userModified", "workspaceId" FROM "Conversation";
DROP TABLE "Conversation";
ALTER TABLE "new_Conversation" RENAME TO "Conversation";
CREATE UNIQUE INDEX "Conversation_seedKey_key" ON "Conversation"("seedKey");
CREATE INDEX "Conversation_assigneeId_idx" ON "Conversation"("assigneeId");
CREATE INDEX "Conversation_status_idx" ON "Conversation"("status");
CREATE INDEX "Conversation_lastMessageAt_idx" ON "Conversation"("lastMessageAt");
CREATE INDEX "Conversation_mailboxId_idx" ON "Conversation"("mailboxId");
CREATE INDEX "Conversation_workspaceId_idx" ON "Conversation"("workspaceId");
CREATE UNIQUE INDEX "Conversation_workspaceId_mailboxId_externalThreadId_key" ON "Conversation"("workspaceId", "mailboxId", "externalThreadId");
CREATE TABLE "new_Mailbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "replyTo" TEXT,
    "username" TEXT NOT NULL,
    "passwordCiphertext" TEXT NOT NULL,
    "smtpHost" TEXT NOT NULL,
    "smtpPort" INTEGER NOT NULL DEFAULT 587,
    "smtpSecure" BOOLEAN NOT NULL DEFAULT false,
    "imapHost" TEXT NOT NULL,
    "imapPort" INTEGER NOT NULL DEFAULT 993,
    "imapSecure" BOOLEAN NOT NULL DEFAULT true,
    "folder" TEXT NOT NULL DEFAULT 'INBOX',
    "authType" TEXT NOT NULL DEFAULT 'password',
    "signature" TEXT,
    "aliases" TEXT,
    "sentFolder" TEXT NOT NULL DEFAULT 'Sent',
    "draftsFolder" TEXT NOT NULL DEFAULT 'Drafts',
    "syncSent" BOOLEAN NOT NULL DEFAULT true,
    "syncDrafts" BOOLEAN NOT NULL DEFAULT true,
    "syncReadState" BOOLEAN NOT NULL DEFAULT true,
    "maxPerHour" INTEGER,
    "maxPerDay" INTEGER,
    "routingStrategy" TEXT NOT NULL DEFAULT 'none',
    "routingTeamId" TEXT,
    "roundRobinCursor" INTEGER NOT NULL DEFAULT 0,
    "slaFirstResponseMinutes" INTEGER,
    "slaNextResponseMinutes" INTEGER,
    "deliverabilityReport" TEXT,
    "deliverabilityCheckedAt" DATETIME,
    "oauthProvider" TEXT,
    "oauthRefreshCiphertext" TEXT,
    "oauthAccessCiphertext" TEXT,
    "oauthExpiresAt" DATETIME,
    "oauthScope" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ignoreAutoReplies" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" DATETIME,
    "lastSyncError" TEXT,
    "uidValidity" TEXT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "syncLockedAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Mailbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Mailbox" ("createdAt", "createdById", "email", "enabled", "folder", "fromName", "id", "ignoreAutoReplies", "imapHost", "imapPort", "imapSecure", "isDefault", "lastSyncAt", "lastSyncError", "lastUid", "name", "passwordCiphertext", "replyTo", "smtpHost", "smtpPort", "smtpSecure", "syncEnabled", "syncLockedAt", "uidValidity", "updatedAt", "username", "workspaceId") SELECT "createdAt", "createdById", "email", "enabled", "folder", "fromName", "id", "ignoreAutoReplies", "imapHost", "imapPort", "imapSecure", "isDefault", "lastSyncAt", "lastSyncError", "lastUid", "name", "passwordCiphertext", "replyTo", "smtpHost", "smtpPort", "smtpSecure", "syncEnabled", "syncLockedAt", "uidValidity", "updatedAt", "username", "workspaceId" FROM "Mailbox";
DROP TABLE "Mailbox";
ALTER TABLE "new_Mailbox" RENAME TO "Mailbox";
CREATE INDEX "Mailbox_workspaceId_isDefault_idx" ON "Mailbox"("workspaceId", "isDefault");
CREATE UNIQUE INDEX "Mailbox_workspaceId_email_key" ON "Mailbox"("workspaceId", "email");
CREATE TABLE "new_MailboxAccess" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'view',
    "grantedById" TEXT,
    "expiresAt" DATETIME,
    "muteNotifications" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MailboxAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAccess_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MailboxAccess" ("accessLevel", "createdAt", "grantedById", "id", "mailboxId", "updatedAt", "userId", "workspaceId") SELECT "accessLevel", "createdAt", "grantedById", "id", "mailboxId", "updatedAt", "userId", "workspaceId" FROM "MailboxAccess";
DROP TABLE "MailboxAccess";
ALTER TABLE "new_MailboxAccess" RENAME TO "MailboxAccess";
CREATE INDEX "MailboxAccess_workspaceId_userId_idx" ON "MailboxAccess"("workspaceId", "userId");
CREATE UNIQUE INDEX "MailboxAccess_mailboxId_userId_key" ON "MailboxAccess"("mailboxId", "userId");
CREATE TABLE "new_MailboxAttachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BLOB NOT NULL,
    "storageKey" TEXT,
    "sha256" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'clean',
    "scanDetail" TEXT,
    "quarantinedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailboxAttachment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MailboxAttachment" ("content", "contentType", "createdAt", "filename", "id", "messageId", "size", "workspaceId") SELECT "content", "contentType", "createdAt", "filename", "id", "messageId", "size", "workspaceId" FROM "MailboxAttachment";
DROP TABLE "MailboxAttachment";
ALTER TABLE "new_MailboxAttachment" RENAME TO "MailboxAttachment";
CREATE INDEX "MailboxAttachment_messageId_idx" ON "MailboxAttachment"("messageId");
CREATE INDEX "MailboxAttachment_workspaceId_idx" ON "MailboxAttachment"("workspaceId");
CREATE TABLE "new_Message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "conversationId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'email',
    "body" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorId" TEXT,
    "subject" TEXT,
    "fromEmail" TEXT,
    "toEmail" TEXT,
    "ccEmails" TEXT,
    "bccEmails" TEXT,
    "htmlBody" TEXT,
    "externalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'sent',
    "seenAt" DATETIME,
    "imapUid" INTEGER,
    "imapFolder" TEXT,
    "legalHold" BOOLEAN NOT NULL DEFAULT false,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Message_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Message_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Message" ("authorId", "authorName", "body", "conversationId", "createdAt", "direction", "externalId", "fromEmail", "htmlBody", "id", "isSeed", "kind", "seedDate", "seedKey", "status", "subject", "toEmail", "workspaceId") SELECT "authorId", "authorName", "body", "conversationId", "createdAt", "direction", "externalId", "fromEmail", "htmlBody", "id", "isSeed", "kind", "seedDate", "seedKey", "status", "subject", "toEmail", "workspaceId" FROM "Message";
DROP TABLE "Message";
ALTER TABLE "new_Message" RENAME TO "Message";
CREATE UNIQUE INDEX "Message_seedKey_key" ON "Message"("seedKey");
CREATE INDEX "Message_conversationId_idx" ON "Message"("conversationId");
CREATE INDEX "Message_externalId_idx" ON "Message"("externalId");
CREATE INDEX "Message_workspaceId_idx" ON "Message"("workspaceId");
CREATE UNIQUE INDEX "Message_conversationId_externalId_key" ON "Message"("conversationId", "externalId");
CREATE TABLE "new_Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "teamScoping" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "timezone" TEXT NOT NULL DEFAULT 'America/Los_Angeles',
    "dateFormat" TEXT NOT NULL DEFAULT 'MMM d, yyyy',
    "timeFormat" TEXT NOT NULL DEFAULT '12h',
    "weekStartsOn" INTEGER NOT NULL DEFAULT 0,
    "currencyDecimals" INTEGER NOT NULL DEFAULT 0,
    "thousandsSeparator" TEXT NOT NULL DEFAULT ',',
    "decimalSeparator" TEXT NOT NULL DEFAULT '.',
    "currencyPosition" TEXT NOT NULL DEFAULT 'before',
    "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 1,
    "brandColor" TEXT NOT NULL DEFAULT '#FF7A59',
    "logoDataUrl" TEXT,
    "notifyDealAssigned" BOOLEAN NOT NULL DEFAULT true,
    "notifyTaskDue" BOOLEAN NOT NULL DEFAULT true,
    "notifyInbox" BOOLEAN NOT NULL DEFAULT true,
    "mailboxSendMode" TEXT NOT NULL DEFAULT 'approval',
    "mailboxDefaultAccessLevel" TEXT NOT NULL DEFAULT 'none',
    "mailboxRetentionDays" INTEGER,
    "mailboxDlpRules" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Workspace" ("brandColor", "createdAt", "currency", "currencyDecimals", "currencyPosition", "dateFormat", "decimalSeparator", "fiscalYearStartMonth", "id", "logoDataUrl", "mailboxSendMode", "name", "notifyDealAssigned", "notifyInbox", "notifyTaskDue", "slug", "teamScoping", "thousandsSeparator", "timeFormat", "timezone", "updatedAt", "weekStartsOn") SELECT "brandColor", "createdAt", "currency", "currencyDecimals", "currencyPosition", "dateFormat", "decimalSeparator", "fiscalYearStartMonth", "id", "logoDataUrl", "mailboxSendMode", "name", "notifyDealAssigned", "notifyInbox", "notifyTaskDue", "slug", "teamScoping", "thousandsSeparator", "timeFormat", "timezone", "updatedAt", "weekStartsOn" FROM "Workspace";
DROP TABLE "Workspace";
ALTER TABLE "new_Workspace" RENAME TO "Workspace";
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "MailboxTeamAccess_workspaceId_teamId_idx" ON "MailboxTeamAccess"("workspaceId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "MailboxTeamAccess_mailboxId_teamId_key" ON "MailboxTeamAccess"("mailboxId", "teamId");

-- CreateIndex
CREATE INDEX "MailboxFolder_workspaceId_idx" ON "MailboxFolder"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "MailboxFolder_mailboxId_name_key" ON "MailboxFolder"("mailboxId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "MailboxOAuthApp_workspaceId_provider_key" ON "MailboxOAuthApp"("workspaceId", "provider");

-- CreateIndex
CREATE INDEX "EmailOutboxAttachment_workspaceId_idx" ON "EmailOutboxAttachment"("workspaceId");

-- CreateIndex
CREATE INDEX "EmailOutboxAttachment_outboxId_idx" ON "EmailOutboxAttachment"("outboxId");

-- CreateIndex
CREATE INDEX "EmailSuppression_workspaceId_reason_idx" ON "EmailSuppression"("workspaceId", "reason");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_workspaceId_email_key" ON "EmailSuppression"("workspaceId", "email");

-- CreateIndex
CREATE INDEX "JobLease_expiresAt_idx" ON "JobLease"("expiresAt");

-- CreateIndex
CREATE INDEX "RealtimeEvent_createdAt_idx" ON "RealtimeEvent"("createdAt");

-- CreateIndex
CREATE INDEX "RealtimeEvent_workspaceId_createdAt_idx" ON "RealtimeEvent"("workspaceId", "createdAt");


-- Full-text message search. Kept in sync with Message rows through triggers so
-- existing search can find mail bodies without a second indexer.
CREATE VIRTUAL TABLE IF NOT EXISTS "MessageFts" USING fts5(
  messageId UNINDEXED,
  conversationId UNINDEXED,
  workspaceId UNINDEXED,
  subject,
  body,
  fromEmail,
  toEmail
);

INSERT INTO "MessageFts" (messageId, conversationId, workspaceId, subject, body, fromEmail, toEmail)
SELECT m.id, m.conversationId, COALESCE(m.workspaceId, ''), COALESCE(m.subject, ''), m.body,
  COALESCE(m.fromEmail, ''), COALESCE(m.toEmail, '')
FROM "Message" m
WHERE NOT EXISTS (SELECT 1 FROM "MessageFts" f WHERE f.messageId = m.id);

CREATE TRIGGER IF NOT EXISTS "MessageFts_ai" AFTER INSERT ON "Message" BEGIN
  INSERT INTO "MessageFts" (messageId, conversationId, workspaceId, subject, body, fromEmail, toEmail)
  VALUES (new.id, new.conversationId, COALESCE(new.workspaceId, ''), COALESCE(new.subject, ''),
    new.body, COALESCE(new.fromEmail, ''), COALESCE(new.toEmail, ''));
END;

CREATE TRIGGER IF NOT EXISTS "MessageFts_au" AFTER UPDATE ON "Message" BEGIN
  DELETE FROM "MessageFts" WHERE messageId = old.id;
  INSERT INTO "MessageFts" (messageId, conversationId, workspaceId, subject, body, fromEmail, toEmail)
  VALUES (new.id, new.conversationId, COALESCE(new.workspaceId, ''), COALESCE(new.subject, ''),
    new.body, COALESCE(new.fromEmail, ''), COALESCE(new.toEmail, ''));
END;

CREATE TRIGGER IF NOT EXISTS "MessageFts_ad" AFTER DELETE ON "Message" BEGIN
  DELETE FROM "MessageFts" WHERE messageId = old.id;
END;
