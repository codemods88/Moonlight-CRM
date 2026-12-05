-- Spam quarantine/blocklist policy and two-way IMAP draft tracking.

ALTER TABLE "Message" ADD COLUMN "spamDetail" TEXT;

ALTER TABLE "Mailbox" ADD COLUMN "spamThreshold" INTEGER NOT NULL DEFAULT 6;
ALTER TABLE "Mailbox" ADD COLUMN "spamBlocklist" TEXT;

ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftUid" INTEGER;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftFolder" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftUidValidity" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "imapDraftSyncedAt" DATETIME;
-- SQLite refuses a non-constant default on ALTER TABLE ADD COLUMN. Use a
-- constant placeholder, then backfill existing drafts; Prisma writes the real
-- timestamp for every row it creates or updates.
ALTER TABLE "EmailOutbox" ADD COLUMN "updatedAt" DATETIME NOT NULL DEFAULT '1970-01-01 00:00:00';
UPDATE "EmailOutbox" SET "updatedAt" = "createdAt";
