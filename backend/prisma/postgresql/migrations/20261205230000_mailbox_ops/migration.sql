-- Mailbox operations: inbound trust, backfill/IDLE, business hours,
-- scheduled send and a send-attempt journal for uncertain deliveries.

ALTER TABLE "Message" ADD COLUMN "inboundAuth" TEXT;
ALTER TABLE "Message" ADD COLUMN "spamScore" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Message" ADD COLUMN "spamStatus" TEXT NOT NULL DEFAULT 'clean';

ALTER TABLE "Mailbox" ADD COLUMN "backfillDays" INTEGER;
ALTER TABLE "Mailbox" ADD COLUMN "businessHours" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC';

ALTER TABLE "EmailOutbox" ADD COLUMN "scheduledAt" TIMESTAMP(3);

CREATE TABLE "EmailSendAttempt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "outboxId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "messageId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'started',
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "EmailSendAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailSendAttempt_outboxId_attempt_key"
    ON "EmailSendAttempt"("outboxId", "attempt");
CREATE INDEX "EmailSendAttempt_workspaceId_status_idx"
    ON "EmailSendAttempt"("workspaceId", "status");
