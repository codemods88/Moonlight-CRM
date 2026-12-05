-- Spam quarantine/blocklist policy and two-way IMAP draft tracking.

ALTER TABLE "Message" ADD COLUMN "spamDetail" TEXT;

ALTER TABLE "Mailbox" ADD COLUMN "spamThreshold" INTEGER NOT NULL DEFAULT 6;
ALTER TABLE "Mailbox" ADD COLUMN "spamBlocklist" TEXT;

ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftUid" INTEGER;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftFolder" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftUidValidity" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftSyncedAt" TIMESTAMP(3);
ALTER TABLE "EmailOutbox" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
