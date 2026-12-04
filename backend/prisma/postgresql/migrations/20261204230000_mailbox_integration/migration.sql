-- AlterTable
ALTER TABLE "public"."Workspace" ADD COLUMN "mailboxSendMode" TEXT NOT NULL DEFAULT 'approval';

-- AlterTable
ALTER TABLE "public"."Conversation" ADD COLUMN "mailboxId" TEXT;
ALTER TABLE "public"."Conversation" ADD COLUMN "externalThreadId" TEXT;

-- AlterTable
ALTER TABLE "public"."Message" ADD COLUMN "subject" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN "fromEmail" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN "toEmail" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN "htmlBody" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN "externalId" TEXT;
ALTER TABLE "public"."Message" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'sent';

-- AlterTable
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "mailboxId" TEXT;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "conversationId" TEXT;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "rfcMessageId" TEXT;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "inReplyTo" TEXT;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "references" TEXT;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "public"."EmailOutbox" ADD COLUMN "lastAttemptAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "public"."Mailbox" (
    "id" TEXT NOT NULL,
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
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "uidValidity" TEXT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "syncLockedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."MailboxAttachment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailboxAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Mailbox_workspaceId_email_key" ON "public"."Mailbox"("workspaceId", "email");

-- CreateIndex
CREATE INDEX "Mailbox_workspaceId_isDefault_idx" ON "public"."Mailbox"("workspaceId", "isDefault");

-- CreateIndex
CREATE INDEX "MailboxAttachment_messageId_idx" ON "public"."MailboxAttachment"("messageId");

-- CreateIndex
CREATE INDEX "MailboxAttachment_workspaceId_idx" ON "public"."MailboxAttachment"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_workspaceId_mailboxId_externalThreadId_key" ON "public"."Conversation"("workspaceId", "mailboxId", "externalThreadId");

-- CreateIndex
CREATE INDEX "Conversation_mailboxId_idx" ON "public"."Conversation"("mailboxId");

-- CreateIndex
CREATE UNIQUE INDEX "Message_conversationId_externalId_key" ON "public"."Message"("conversationId", "externalId");

-- CreateIndex
CREATE INDEX "Message_externalId_idx" ON "public"."Message"("externalId");

-- CreateIndex
CREATE INDEX "EmailOutbox_mailboxId_idx" ON "public"."EmailOutbox"("mailboxId");

-- CreateIndex
CREATE INDEX "EmailOutbox_conversationId_idx" ON "public"."EmailOutbox"("conversationId");

-- AddForeignKey
ALTER TABLE "public"."Conversation" ADD CONSTRAINT "Conversation_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "public"."Mailbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."EmailOutbox" ADD CONSTRAINT "EmailOutbox_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "public"."Mailbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."Mailbox" ADD CONSTRAINT "Mailbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."MailboxAttachment" ADD CONSTRAINT "MailboxAttachment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."MailboxAttachment" ADD CONSTRAINT "MailboxAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "public"."Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
