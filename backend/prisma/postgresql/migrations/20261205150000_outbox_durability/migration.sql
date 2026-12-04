ALTER TABLE "EmailOutbox" ADD COLUMN "dedupeKey" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "failureType" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "nextAttemptAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "EmailOutbox_dedupeKey_key" ON "EmailOutbox"("dedupeKey");
CREATE INDEX "EmailOutbox_status_nextAttemptAt_idx" ON "EmailOutbox"("status", "nextAttemptAt");
CREATE INDEX "EmailOutbox_status_lastAttemptAt_idx" ON "EmailOutbox"("status", "lastAttemptAt");
