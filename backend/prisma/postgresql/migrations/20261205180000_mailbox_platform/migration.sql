-- Mailbox platform: OAuth credentials, two-way folder sync, deliverability
-- guardrails, outbound attachments, routing/SLA, retention and storage.

ALTER TABLE "Workspace" ADD COLUMN "mailboxDefaultAccessLevel" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Workspace" ADD COLUMN "mailboxRetentionDays" INTEGER;
ALTER TABLE "Workspace" ADD COLUMN "mailboxDlpRules" TEXT;

ALTER TABLE "User" ADD COLUMN "emailSignature" TEXT;

ALTER TABLE "Conversation" ADD COLUMN "firstResponseAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "lastInboundAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "slaDueAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "slaBreachedAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "slaNotifiedAt" TIMESTAMP(3);
ALTER TABLE "Conversation" ADD COLUMN "legalHold" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Message" ADD COLUMN "seenAt" TIMESTAMP(3);
ALTER TABLE "Message" ADD COLUMN "ccEmails" TEXT;
ALTER TABLE "Message" ADD COLUMN "bccEmails" TEXT;
ALTER TABLE "Message" ADD COLUMN "imapUid" INTEGER;
ALTER TABLE "Message" ADD COLUMN "imapFolder" TEXT;
ALTER TABLE "Message" ADD COLUMN "legalHold" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Mailbox" ADD COLUMN "authType" TEXT NOT NULL DEFAULT 'password';
ALTER TABLE "Mailbox" ADD COLUMN "signature" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "aliases" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "sentFolder" TEXT NOT NULL DEFAULT 'Sent';
ALTER TABLE "Mailbox" ADD COLUMN "draftsFolder" TEXT NOT NULL DEFAULT 'Drafts';
ALTER TABLE "Mailbox" ADD COLUMN "syncSent" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Mailbox" ADD COLUMN "syncDrafts" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Mailbox" ADD COLUMN "syncReadState" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Mailbox" ADD COLUMN "maxPerHour" INTEGER;
ALTER TABLE "Mailbox" ADD COLUMN "maxPerDay" INTEGER;
ALTER TABLE "Mailbox" ADD COLUMN "routingStrategy" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "Mailbox" ADD COLUMN "routingTeamId" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "roundRobinCursor" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Mailbox" ADD COLUMN "slaFirstResponseMinutes" INTEGER;
ALTER TABLE "Mailbox" ADD COLUMN "slaNextResponseMinutes" INTEGER;
ALTER TABLE "Mailbox" ADD COLUMN "deliverabilityReport" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "deliverabilityCheckedAt" TIMESTAMP(3);
ALTER TABLE "Mailbox" ADD COLUMN "oauthProvider" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "oauthRefreshCiphertext" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "oauthAccessCiphertext" TEXT;
ALTER TABLE "Mailbox" ADD COLUMN "oauthExpiresAt" TIMESTAMP(3);
ALTER TABLE "Mailbox" ADD COLUMN "oauthScope" TEXT;

ALTER TABLE "MailboxAccess" ADD COLUMN "expiresAt" TIMESTAMP(3);
ALTER TABLE "MailboxAccess" ADD COLUMN "muteNotifications" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MailboxAttachment" ADD COLUMN "storageKey" TEXT;
ALTER TABLE "MailboxAttachment" ADD COLUMN "sha256" TEXT;
ALTER TABLE "MailboxAttachment" ADD COLUMN "scanStatus" TEXT NOT NULL DEFAULT 'clean';
ALTER TABLE "MailboxAttachment" ADD COLUMN "scanDetail" TEXT;
ALTER TABLE "MailboxAttachment" ADD COLUMN "quarantinedAt" TIMESTAMP(3);

ALTER TABLE "EmailOutbox" ADD COLUMN "htmlBody" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "fromEmail" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "blockedReason" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "ccEmails" TEXT;
ALTER TABLE "EmailOutbox" ADD COLUMN "bccEmails" TEXT;

CREATE TABLE "MailboxTeamAccess" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'view',
    "grantedById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailboxTeamAccess_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MailboxFolder" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'custom',
    "uidValidity" TEXT,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailboxFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MailboxOAuthApp" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretCiphertext" TEXT NOT NULL,
    "tenantId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailboxOAuthApp_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailOutboxAttachment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "outboxId" TEXT,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "storageKey" TEXT,
    "sha256" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'clean',
    "scanDetail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailOutboxAttachment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'manual',
    "scope" TEXT NOT NULL DEFAULT 'all',
    "detail" TEXT,
    "source" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "JobLease" (
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "JobLease_pkey" PRIMARY KEY ("name")
);

CREATE TABLE "RealtimeEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "targetUserId" TEXT,
    "mailboxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RealtimeEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MailboxTeamAccess_mailboxId_teamId_key" ON "MailboxTeamAccess"("mailboxId", "teamId");
CREATE INDEX "MailboxTeamAccess_workspaceId_teamId_idx" ON "MailboxTeamAccess"("workspaceId", "teamId");
CREATE UNIQUE INDEX "MailboxFolder_mailboxId_name_key" ON "MailboxFolder"("mailboxId", "name");
CREATE INDEX "MailboxFolder_workspaceId_idx" ON "MailboxFolder"("workspaceId");
CREATE UNIQUE INDEX "MailboxOAuthApp_workspaceId_provider_key" ON "MailboxOAuthApp"("workspaceId", "provider");
CREATE INDEX "EmailOutboxAttachment_workspaceId_idx" ON "EmailOutboxAttachment"("workspaceId");
CREATE INDEX "EmailOutboxAttachment_outboxId_idx" ON "EmailOutboxAttachment"("outboxId");
CREATE UNIQUE INDEX "EmailSuppression_workspaceId_email_key" ON "EmailSuppression"("workspaceId", "email");
CREATE INDEX "EmailSuppression_workspaceId_reason_idx" ON "EmailSuppression"("workspaceId", "reason");
CREATE INDEX "JobLease_expiresAt_idx" ON "JobLease"("expiresAt");
CREATE INDEX "RealtimeEvent_createdAt_idx" ON "RealtimeEvent"("createdAt");
CREATE INDEX "RealtimeEvent_workspaceId_createdAt_idx" ON "RealtimeEvent"("workspaceId", "createdAt");

ALTER TABLE "MailboxTeamAccess" ADD CONSTRAINT "MailboxTeamAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxTeamAccess" ADD CONSTRAINT "MailboxTeamAccess_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxTeamAccess" ADD CONSTRAINT "MailboxTeamAccess_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxFolder" ADD CONSTRAINT "MailboxFolder_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxFolder" ADD CONSTRAINT "MailboxFolder_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxOAuthApp" ADD CONSTRAINT "MailboxOAuthApp_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailOutboxAttachment" ADD CONSTRAINT "EmailOutboxAttachment_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "EmailOutbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailOutboxAttachment" ADD CONSTRAINT "EmailOutboxAttachment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RealtimeEvent" ADD CONSTRAINT "RealtimeEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Message and subject/body search. The SQLite path uses the MessageFts table;
-- PostgreSQL uses this expression index through to_tsvector queries.
CREATE INDEX "Message_search_idx" ON "Message" USING GIN (
    to_tsvector('simple',
        coalesce("subject", '') || ' ' || "body" || ' ' ||
        coalesce("fromEmail", '') || ' ' || coalesce("toEmail", ''))
);
