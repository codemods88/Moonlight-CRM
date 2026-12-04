ALTER TABLE "Notification" ADD COLUMN "mailboxId" TEXT;

CREATE INDEX "Notification_mailboxId_idx" ON "Notification"("mailboxId");
