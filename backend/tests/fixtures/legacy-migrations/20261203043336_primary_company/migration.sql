-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Contact" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Contact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contact_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Contact" ("address", "city", "createdAt", "deletedAt", "email", "firstName", "id", "isHomeowner", "isSeed", "lastActivityAt", "lastName", "leadStatus", "lifecycleStage", "ownerId", "phone", "seedDate", "seedKey", "state", "title", "updatedAt", "userModified") SELECT "address", "city", "createdAt", "deletedAt", "email", "firstName", "id", "isHomeowner", "isSeed", "lastActivityAt", "lastName", "leadStatus", "lifecycleStage", "ownerId", "phone", "seedDate", "seedKey", "state", "title", "updatedAt", "userModified" FROM "Contact";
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
CREATE TABLE "new_Deal" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Deal_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "Pipeline" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "PipelineStage" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_primaryContactId_fkey" FOREIGN KEY ("primaryContactId") REFERENCES "Contact" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Deal_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Deal" ("amount", "closeDate", "closedAt", "createdAt", "deletedAt", "description", "id", "isSeed", "lostReason", "name", "ownerId", "pipelineId", "primaryContactId", "priority", "seedDate", "seedKey", "stageId", "updatedAt", "userModified") SELECT "amount", "closeDate", "closedAt", "createdAt", "deletedAt", "description", "id", "isSeed", "lostReason", "name", "ownerId", "pipelineId", "primaryContactId", "priority", "seedDate", "seedKey", "stageId", "updatedAt", "userModified" FROM "Deal";
DROP TABLE "Deal";
ALTER TABLE "new_Deal" RENAME TO "Deal";
CREATE UNIQUE INDEX "Deal_seedKey_key" ON "Deal"("seedKey");
CREATE INDEX "Deal_ownerId_idx" ON "Deal"("ownerId");
CREATE INDEX "Deal_stageId_idx" ON "Deal"("stageId");
CREATE INDEX "Deal_pipelineId_idx" ON "Deal"("pipelineId");
CREATE INDEX "Deal_companyId_idx" ON "Deal"("companyId");
CREATE INDEX "Deal_closeDate_idx" ON "Deal"("closeDate");
CREATE INDEX "Deal_deletedAt_idx" ON "Deal"("deletedAt");
CREATE TABLE "new_Ticket" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Ticket_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ticket_primaryContactId_fkey" FOREIGN KEY ("primaryContactId") REFERENCES "Contact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Ticket_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Ticket" ("category", "closedAt", "createdAt", "deletedAt", "description", "id", "isSeed", "name", "ownerId", "primaryContactId", "priority", "seedDate", "seedKey", "source", "status", "updatedAt", "userModified") SELECT "category", "closedAt", "createdAt", "deletedAt", "description", "id", "isSeed", "name", "ownerId", "primaryContactId", "priority", "seedDate", "seedKey", "source", "status", "updatedAt", "userModified" FROM "Ticket";
DROP TABLE "Ticket";
ALTER TABLE "new_Ticket" RENAME TO "Ticket";
CREATE UNIQUE INDEX "Ticket_seedKey_key" ON "Ticket"("seedKey");
CREATE INDEX "Ticket_ownerId_idx" ON "Ticket"("ownerId");
CREATE INDEX "Ticket_status_idx" ON "Ticket"("status");
CREATE INDEX "Ticket_priority_idx" ON "Ticket"("priority");
CREATE INDEX "Ticket_companyId_idx" ON "Ticket"("companyId");
CREATE INDEX "Ticket_deletedAt_idx" ON "Ticket"("deletedAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
