-- Frozen bridge from the pre-rewrite SQLite migration history to the current schema.
-- Generated with `prisma migrate diff` from the three legacy migrations to schema.prisma.
-- Do not regenerate from a database that already contains Workspace data.

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "teamScoping" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WorkspaceInvite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "token" TEXT NOT NULL,
    "invitedById" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "acceptedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkspaceInvite_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CustomField" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "objectType" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'text',
    "options" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CustomField_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EmailOutbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "kind" TEXT NOT NULL DEFAULT 'sequence',
    "sequenceId" TEXT,
    "contactId" TEXT,
    "createdById" TEXT,
    "error" TEXT,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailOutbox_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SequenceRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "sequenceId" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "advanced" INTEGER NOT NULL DEFAULT 0,
    "completed" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'success',
    "error" TEXT,
    CONSTRAINT "SequenceRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Activity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "subject" TEXT,
    "direction" TEXT,
    "outcome" TEXT,
    "duration" INTEGER,
    "occurredAt" DATETIME NOT NULL,
    "ownerId" TEXT,
    "meta" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Activity_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Activity_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Activity" ("body", "createdAt", "direction", "duration", "id", "isSeed", "meta", "occurredAt", "outcome", "ownerId", "seedDate", "seedKey", "subject", "title", "type", "updatedAt", "userModified") SELECT "body", "createdAt", "direction", "duration", "id", "isSeed", "meta", "occurredAt", "outcome", "ownerId", "seedDate", "seedKey", "subject", "title", "type", "updatedAt", "userModified" FROM "Activity";
DROP TABLE "Activity";
ALTER TABLE "new_Activity" RENAME TO "Activity";
CREATE UNIQUE INDEX "Activity_seedKey_key" ON "Activity"("seedKey");
CREATE INDEX "Activity_occurredAt_idx" ON "Activity"("occurredAt");
CREATE INDEX "Activity_type_idx" ON "Activity"("type");
CREATE INDEX "Activity_ownerId_idx" ON "Activity"("ownerId");
CREATE INDEX "Activity_workspaceId_idx" ON "Activity"("workspaceId");
CREATE TABLE "new_AppSetting" (
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("workspaceId", "key"),
    CONSTRAINT "AppSetting_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_AppSetting" ("key", "updatedAt", "value") SELECT "key", "updatedAt", "value" FROM "AppSetting";
DROP TABLE "AppSetting";
ALTER TABLE "new_AppSetting" RENAME TO "AppSetting";
CREATE TABLE "new_AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "summary" TEXT NOT NULL,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_AuditLog" ("action", "actorId", "createdAt", "entityId", "entityType", "id", "metadata", "summary") SELECT "action", "actorId", "createdAt", "entityId", "entityType", "id", "metadata", "summary" FROM "AuditLog";
DROP TABLE "AuditLog";
ALTER TABLE "new_AuditLog" RENAME TO "AuditLog";
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");
CREATE INDEX "AuditLog_workspaceId_idx" ON "AuditLog"("workspaceId");
CREATE TABLE "new_Company" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "phone" TEXT,
    "industry" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'CA',
    "employeeCount" INTEGER,
    "description" TEXT,
    "ownerId" TEXT NOT NULL,
    "lastActivityAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" DATETIME,
    "tags" TEXT,
    "customFields" TEXT,
    "leadScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Company_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Company_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Company" ("city", "createdAt", "deletedAt", "description", "domain", "employeeCount", "id", "industry", "isSeed", "lastActivityAt", "name", "ownerId", "phone", "seedDate", "seedKey", "state", "updatedAt", "userModified") SELECT "city", "createdAt", "deletedAt", "description", "domain", "employeeCount", "id", "industry", "isSeed", "lastActivityAt", "name", "ownerId", "phone", "seedDate", "seedKey", "state", "updatedAt", "userModified" FROM "Company";
DROP TABLE "Company";
ALTER TABLE "new_Company" RENAME TO "Company";
CREATE UNIQUE INDEX "Company_seedKey_key" ON "Company"("seedKey");
CREATE INDEX "Company_ownerId_idx" ON "Company"("ownerId");
CREATE INDEX "Company_name_idx" ON "Company"("name");
CREATE INDEX "Company_city_idx" ON "Company"("city");
CREATE INDEX "Company_deletedAt_idx" ON "Company"("deletedAt");
CREATE INDEX "Company_workspaceId_idx" ON "Company"("workspaceId");
CREATE TABLE "new_Contact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "title" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'CA',
    "address" TEXT,
    "isHomeowner" BOOLEAN NOT NULL DEFAULT false,
    "lifecycleStage" TEXT NOT NULL,
    "leadStatus" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "companyId" TEXT,
    "lastActivityAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" DATETIME,
    "tags" TEXT,
    "customFields" TEXT,
    "leadScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Contact_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Contact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contact_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Contact" ("address", "city", "companyId", "createdAt", "deletedAt", "email", "firstName", "id", "isHomeowner", "isSeed", "lastActivityAt", "lastName", "leadStatus", "lifecycleStage", "ownerId", "phone", "seedDate", "seedKey", "state", "title", "updatedAt", "userModified") SELECT "address", "city", "companyId", "createdAt", "deletedAt", "email", "firstName", "id", "isHomeowner", "isSeed", "lastActivityAt", "lastName", "leadStatus", "lifecycleStage", "ownerId", "phone", "seedDate", "seedKey", "state", "title", "updatedAt", "userModified" FROM "Contact";
DROP TABLE "Contact";
ALTER TABLE "new_Contact" RENAME TO "Contact";
CREATE UNIQUE INDEX "Contact_seedKey_key" ON "Contact"("seedKey");
CREATE INDEX "Contact_ownerId_idx" ON "Contact"("ownerId");
CREATE INDEX "Contact_companyId_idx" ON "Contact"("companyId");
CREATE INDEX "Contact_email_idx" ON "Contact"("email");
CREATE INDEX "Contact_lastName_firstName_idx" ON "Contact"("lastName", "firstName");
CREATE INDEX "Contact_lifecycleStage_idx" ON "Contact"("lifecycleStage");
CREATE INDEX "Contact_leadStatus_idx" ON "Contact"("leadStatus");
CREATE INDEX "Contact_deletedAt_idx" ON "Contact"("deletedAt");
CREATE INDEX "Contact_workspaceId_idx" ON "Contact"("workspaceId");
CREATE TABLE "new_Conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "subject" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assigneeId" TEXT,
    "contactId" TEXT NOT NULL,
    "unread" BOOLEAN NOT NULL DEFAULT false,
    "lastMessageAt" DATETIME NOT NULL,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Conversation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Conversation_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Conversation" ("assigneeId", "channel", "contactId", "createdAt", "id", "isSeed", "lastMessageAt", "seedDate", "seedKey", "status", "subject", "unread", "updatedAt", "userModified") SELECT "assigneeId", "channel", "contactId", "createdAt", "id", "isSeed", "lastMessageAt", "seedDate", "seedKey", "status", "subject", "unread", "updatedAt", "userModified" FROM "Conversation";
DROP TABLE "Conversation";
ALTER TABLE "new_Conversation" RENAME TO "Conversation";
CREATE UNIQUE INDEX "Conversation_seedKey_key" ON "Conversation"("seedKey");
CREATE INDEX "Conversation_assigneeId_idx" ON "Conversation"("assigneeId");
CREATE INDEX "Conversation_status_idx" ON "Conversation"("status");
CREATE INDEX "Conversation_lastMessageAt_idx" ON "Conversation"("lastMessageAt");
CREATE INDEX "Conversation_workspaceId_idx" ON "Conversation"("workspaceId");
CREATE TABLE "new_Deal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "pipelineId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "closeDate" DATETIME NOT NULL,
    "closedAt" DATETIME,
    "lostReason" TEXT,
    "priority" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "primaryContactId" TEXT NOT NULL,
    "companyId" TEXT,
    "description" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" DATETIME,
    "tags" TEXT,
    "customFields" TEXT,
    "leadScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Deal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Deal_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "Pipeline" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "PipelineStage" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_primaryContactId_fkey" FOREIGN KEY ("primaryContactId") REFERENCES "Contact" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Deal" ("amount", "closeDate", "closedAt", "companyId", "createdAt", "deletedAt", "description", "id", "isSeed", "lostReason", "name", "ownerId", "pipelineId", "primaryContactId", "priority", "seedDate", "seedKey", "stageId", "updatedAt", "userModified") SELECT "amount", "closeDate", "closedAt", "companyId", "createdAt", "deletedAt", "description", "id", "isSeed", "lostReason", "name", "ownerId", "pipelineId", "primaryContactId", "priority", "seedDate", "seedKey", "stageId", "updatedAt", "userModified" FROM "Deal";
DROP TABLE "Deal";
ALTER TABLE "new_Deal" RENAME TO "Deal";
CREATE UNIQUE INDEX "Deal_seedKey_key" ON "Deal"("seedKey");
CREATE INDEX "Deal_ownerId_idx" ON "Deal"("ownerId");
CREATE INDEX "Deal_stageId_idx" ON "Deal"("stageId");
CREATE INDEX "Deal_pipelineId_idx" ON "Deal"("pipelineId");
CREATE INDEX "Deal_companyId_idx" ON "Deal"("companyId");
CREATE INDEX "Deal_closeDate_idx" ON "Deal"("closeDate");
CREATE INDEX "Deal_deletedAt_idx" ON "Deal"("deletedAt");
CREATE INDEX "Deal_workspaceId_idx" ON "Deal"("workspaceId");
CREATE TABLE "new_EmailTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "ownerId" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "EmailTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EmailTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_EmailTemplate" ("body", "category", "createdAt", "id", "isSeed", "name", "ownerId", "seedKey", "subject", "updatedAt") SELECT "body", "category", "createdAt", "id", "isSeed", "name", "ownerId", "seedKey", "subject", "updatedAt" FROM "EmailTemplate";
DROP TABLE "EmailTemplate";
ALTER TABLE "new_EmailTemplate" RENAME TO "EmailTemplate";
CREATE UNIQUE INDEX "EmailTemplate_seedKey_key" ON "EmailTemplate"("seedKey");
CREATE INDEX "EmailTemplate_workspaceId_idx" ON "EmailTemplate"("workspaceId");
CREATE TABLE "new_Enrollment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "sequenceId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "currentStep" INTEGER NOT NULL DEFAULT 1,
    "enrolledAt" DATETIME NOT NULL,
    "lastActivityAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "Enrollment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Enrollment_sequenceId_fkey" FOREIGN KEY ("sequenceId") REFERENCES "Sequence" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Enrollment_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Enrollment" ("contactId", "currentStep", "enrolledAt", "id", "isSeed", "lastActivityAt", "seedDate", "seedKey", "sequenceId", "status", "userModified") SELECT "contactId", "currentStep", "enrolledAt", "id", "isSeed", "lastActivityAt", "seedDate", "seedKey", "sequenceId", "status", "userModified" FROM "Enrollment";
DROP TABLE "Enrollment";
ALTER TABLE "new_Enrollment" RENAME TO "Enrollment";
CREATE UNIQUE INDEX "Enrollment_seedKey_key" ON "Enrollment"("seedKey");
CREATE INDEX "Enrollment_sequenceId_idx" ON "Enrollment"("sequenceId");
CREATE INDEX "Enrollment_contactId_idx" ON "Enrollment"("contactId");
CREATE INDEX "Enrollment_workspaceId_idx" ON "Enrollment"("workspaceId");
CREATE UNIQUE INDEX "Enrollment_sequenceId_contactId_key" ON "Enrollment"("sequenceId", "contactId");
CREATE TABLE "new_Import" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "objectType" TEXT NOT NULL,
    "fileName" TEXT,
    "status" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'create',
    "newRecords" INTEGER NOT NULL DEFAULT 0,
    "updatedRecords" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "importedById" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Import_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Import_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Import" ("createdAt", "errors", "fileName", "id", "importedById", "isSeed", "mode", "name", "newRecords", "objectType", "seedKey", "status", "updatedRecords") SELECT "createdAt", "errors", "fileName", "id", "importedById", "isSeed", "mode", "name", "newRecords", "objectType", "seedKey", "status", "updatedRecords" FROM "Import";
DROP TABLE "Import";
ALTER TABLE "new_Import" RENAME TO "Import";
CREATE UNIQUE INDEX "Import_seedKey_key" ON "Import"("seedKey");
CREATE INDEX "Import_objectType_idx" ON "Import"("objectType");
CREATE INDEX "Import_workspaceId_idx" ON "Import"("workspaceId");
CREATE TABLE "new_Message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "conversationId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'email',
    "body" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorId" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Message_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Message_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Message" ("authorId", "authorName", "body", "conversationId", "createdAt", "direction", "id", "isSeed", "kind", "seedDate", "seedKey") SELECT "authorId", "authorName", "body", "conversationId", "createdAt", "direction", "id", "isSeed", "kind", "seedDate", "seedKey" FROM "Message";
DROP TABLE "Message";
ALTER TABLE "new_Message" RENAME TO "Message";
CREATE UNIQUE INDEX "Message_seedKey_key" ON "Message"("seedKey");
CREATE INDEX "Message_conversationId_idx" ON "Message"("conversationId");
CREATE INDEX "Message_workspaceId_idx" ON "Message"("workspaceId");
CREATE TABLE "new_Notification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "dedupeKey" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Notification" ("body", "createdAt", "dedupeKey", "id", "link", "read", "title", "type", "userId") SELECT "body", "createdAt", "dedupeKey", "id", "link", "read", "title", "type", "userId" FROM "Notification";
DROP TABLE "Notification";
ALTER TABLE "new_Notification" RENAME TO "Notification";
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
CREATE INDEX "Notification_userId_idx" ON "Notification"("userId");
CREATE INDEX "Notification_workspaceId_idx" ON "Notification"("workspaceId");
CREATE TABLE "new_Pipeline" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "objectType" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Pipeline_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Pipeline" ("createdAt", "id", "isDefault", "name", "objectType", "updatedAt") SELECT "createdAt", "id", "isDefault", "name", "objectType", "updatedAt" FROM "Pipeline";
DROP TABLE "Pipeline";
ALTER TABLE "new_Pipeline" RENAME TO "Pipeline";
CREATE INDEX "Pipeline_workspaceId_idx" ON "Pipeline"("workspaceId");
CREATE TABLE "new_SavedView" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "objectType" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" TEXT NOT NULL DEFAULT '[]',
    "sort" TEXT,
    "dir" TEXT,
    "columns" TEXT,
    "columnOrder" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "ownerId" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SavedView_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SavedView_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_SavedView" ("columnOrder", "columns", "createdAt", "dir", "filters", "id", "isDefault", "isSeed", "name", "objectType", "ownerId", "seedKey", "sort", "updatedAt") SELECT "columnOrder", "columns", "createdAt", "dir", "filters", "id", "isDefault", "isSeed", "name", "objectType", "ownerId", "seedKey", "sort", "updatedAt" FROM "SavedView";
DROP TABLE "SavedView";
ALTER TABLE "new_SavedView" RENAME TO "SavedView";
CREATE UNIQUE INDEX "SavedView_seedKey_key" ON "SavedView"("seedKey");
CREATE INDEX "SavedView_objectType_idx" ON "SavedView"("objectType");
CREATE INDEX "SavedView_workspaceId_idx" ON "SavedView"("workspaceId");
CREATE TABLE "new_Sequence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "ownerId" TEXT,
    "settings" TEXT,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Sequence_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Sequence_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Sequence" ("createdAt", "description", "id", "isSeed", "name", "ownerId", "seedDate", "seedKey", "settings", "status", "updatedAt") SELECT "createdAt", "description", "id", "isSeed", "name", "ownerId", "seedDate", "seedKey", "settings", "status", "updatedAt" FROM "Sequence";
DROP TABLE "Sequence";
ALTER TABLE "new_Sequence" RENAME TO "Sequence";
CREATE UNIQUE INDEX "Sequence_seedKey_key" ON "Sequence"("seedKey");
CREATE INDEX "Sequence_ownerId_idx" ON "Sequence"("ownerId");
CREATE INDEX "Sequence_workspaceId_idx" ON "Sequence"("workspaceId");
CREATE TABLE "new_Task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "dueDate" DATETIME NOT NULL,
    "dueTime" TEXT,
    "type" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "queueId" TEXT,
    "assigneeId" TEXT,
    "contactId" TEXT,
    "companyId" TEXT,
    "notes" TEXT,
    "completedAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Task_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Task_queueId_fkey" FOREIGN KEY ("queueId") REFERENCES "TaskQueue" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Task_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Task_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Task_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Task" ("assigneeId", "companyId", "completedAt", "contactId", "createdAt", "dueDate", "dueTime", "id", "isSeed", "notes", "priority", "queueId", "seedDate", "seedKey", "status", "title", "type", "updatedAt", "userModified") SELECT "assigneeId", "companyId", "completedAt", "contactId", "createdAt", "dueDate", "dueTime", "id", "isSeed", "notes", "priority", "queueId", "seedDate", "seedKey", "status", "title", "type", "updatedAt", "userModified" FROM "Task";
DROP TABLE "Task";
ALTER TABLE "new_Task" RENAME TO "Task";
CREATE UNIQUE INDEX "Task_seedKey_key" ON "Task"("seedKey");
CREATE INDEX "Task_assigneeId_idx" ON "Task"("assigneeId");
CREATE INDEX "Task_status_idx" ON "Task"("status");
CREATE INDEX "Task_dueDate_idx" ON "Task"("dueDate");
CREATE INDEX "Task_contactId_idx" ON "Task"("contactId");
CREATE INDEX "Task_workspaceId_idx" ON "Task"("workspaceId");
CREATE TABLE "new_TaskQueue" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskQueue_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_TaskQueue" ("createdAt", "description", "id", "name") SELECT "createdAt", "description", "id", "name" FROM "TaskQueue";
DROP TABLE "TaskQueue";
ALTER TABLE "new_TaskQueue" RENAME TO "TaskQueue";
CREATE INDEX "TaskQueue_workspaceId_idx" ON "TaskQueue"("workspaceId");
CREATE TABLE "new_Team" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Team_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Team" ("createdAt", "description", "id", "name", "updatedAt") SELECT "createdAt", "description", "id", "name", "updatedAt" FROM "Team";
DROP TABLE "Team";
ALTER TABLE "new_Team" RENAME TO "Team";
CREATE INDEX "Team_workspaceId_idx" ON "Team"("workspaceId");
CREATE UNIQUE INDEX "Team_workspaceId_name_key" ON "Team"("workspaceId", "name");
CREATE TABLE "new_Ticket" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "primaryContactId" TEXT,
    "companyId" TEXT,
    "closedAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "userModified" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" DATETIME,
    "tags" TEXT,
    "customFields" TEXT,
    "leadScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Ticket_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Ticket_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_primaryContactId_fkey" FOREIGN KEY ("primaryContactId") REFERENCES "Contact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Ticket_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Ticket" ("category", "closedAt", "companyId", "createdAt", "deletedAt", "description", "id", "isSeed", "name", "ownerId", "primaryContactId", "priority", "seedDate", "seedKey", "source", "status", "updatedAt", "userModified") SELECT "category", "closedAt", "companyId", "createdAt", "deletedAt", "description", "id", "isSeed", "name", "ownerId", "primaryContactId", "priority", "seedDate", "seedKey", "source", "status", "updatedAt", "userModified" FROM "Ticket";
DROP TABLE "Ticket";
ALTER TABLE "new_Ticket" RENAME TO "Ticket";
CREATE UNIQUE INDEX "Ticket_seedKey_key" ON "Ticket"("seedKey");
CREATE INDEX "Ticket_ownerId_idx" ON "Ticket"("ownerId");
CREATE INDEX "Ticket_status_idx" ON "Ticket"("status");
CREATE INDEX "Ticket_priority_idx" ON "Ticket"("priority");
CREATE INDEX "Ticket_companyId_idx" ON "Ticket"("companyId");
CREATE INDEX "Ticket_deletedAt_idx" ON "Ticket"("deletedAt");
CREATE INDEX "Ticket_workspaceId_idx" ON "Ticket"("workspaceId");
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "role" TEXT NOT NULL DEFAULT 'member',
    "jobTitle" TEXT,
    "teamId" TEXT,
    "lastActiveAt" DATETIME,
    "disabledAt" DATETIME,
    "isSeed" BOOLEAN NOT NULL DEFAULT false,
    "seedKey" TEXT,
    "seedDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "User_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("createdAt", "disabledAt", "email", "emailVerified", "id", "image", "isSeed", "jobTitle", "lastActiveAt", "name", "role", "seedDate", "seedKey", "teamId", "updatedAt") SELECT "createdAt", "disabledAt", "email", "emailVerified", "id", "image", "isSeed", "jobTitle", "lastActiveAt", "name", "role", "seedDate", "seedKey", "teamId", "updatedAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "User_seedKey_key" ON "User"("seedKey");
CREATE INDEX "User_teamId_idx" ON "User"("teamId");
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceInvite_token_key" ON "WorkspaceInvite"("token");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_workspaceId_idx" ON "WorkspaceInvite"("workspaceId");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_email_idx" ON "WorkspaceInvite"("email");

-- CreateIndex
CREATE INDEX "CustomField_workspaceId_idx" ON "CustomField"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomField_workspaceId_objectType_key_key" ON "CustomField"("workspaceId", "objectType", "key");

-- CreateIndex
CREATE INDEX "EmailOutbox_workspaceId_status_idx" ON "EmailOutbox"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "EmailOutbox_contactId_idx" ON "EmailOutbox"("contactId");

-- CreateIndex
CREATE INDEX "SequenceRun_workspaceId_sequenceId_idx" ON "SequenceRun"("workspaceId", "sequenceId");
