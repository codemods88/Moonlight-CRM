-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "mailboxSendMode" TEXT NOT NULL DEFAULT 'approval';

-- CreateTable
CREATE TABLE "Mailbox" (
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

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN "mailboxId" TEXT REFERENCES "Mailbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Conversation" ADD COLUMN "externalThreadId" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "subject" TEXT;
ALTER TABLE "Message" ADD COLUMN "fromEmail" TEXT;
ALTER TABLE "Message" ADD COLUMN "toEmail" TEXT;
ALTER TABLE "Message" ADD COLUMN "htmlBody" TEXT;
ALTER TABLE "Message" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Message" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'sent';

-- AlterTable
ALTER TABLE "EmailOutbox" ADD COLUMN "mailboxId" TEXT REFERENCES "Mailbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EmailOutbox" ADD COLUMN "conversationId" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "rfcMessageId" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "inReplyTo" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "references" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EmailOutbox" ADD COLUMN "lastAttemptAt" DATETIME;

-- CreateTable
CREATE TABLE "MailboxAttachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailboxAttachment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Mailbox_workspaceId_email_key" ON "Mailbox"("workspaceId", "email");

-- CreateIndex
CREATE INDEX "Mailbox_workspaceId_isDefault_idx" ON "Mailbox"("workspaceId", "isDefault");

-- CreateIndex
CREATE INDEX "MailboxAttachment_messageId_idx" ON "MailboxAttachment"("messageId");

-- CreateIndex
CREATE INDEX "MailboxAttachment_workspaceId_idx" ON "MailboxAttachment"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_workspaceId_mailboxId_externalThreadId_key" ON "Conversation"("workspaceId", "mailboxId", "externalThreadId");

-- CreateIndex
CREATE INDEX "Conversation_mailboxId_idx" ON "Conversation"("mailboxId");

-- CreateIndex
CREATE UNIQUE INDEX "Message_conversationId_externalId_key" ON "Message"("conversationId", "externalId");

-- CreateIndex
CREATE INDEX "Message_externalId_idx" ON "Message"("externalId");

-- CreateIndex
CREATE INDEX "EmailOutbox_mailboxId_idx" ON "EmailOutbox"("mailboxId");

-- CreateIndex
CREATE INDEX "EmailOutbox_conversationId_idx" ON "EmailOutbox"("conversationId");
