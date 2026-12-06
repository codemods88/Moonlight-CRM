-- CreateTable
CREATE TABLE "SyncState" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SyncChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "payload" TEXT,
    "actorId" TEXT,
    "clientId" TEXT,
    "clientOpId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SyncReceipt" (
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "opId" TEXT NOT NULL,
    "seq" INTEGER,
    "status" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("workspaceId", "clientId", "opId")
);

-- CreateTable
CREATE TABLE "SyncClient" (
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastSeenSeq" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" DATETIME,
    "platform" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("workspaceId", "clientId")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyncChange_workspaceId_seq_key" ON "SyncChange"("workspaceId", "seq");
CREATE INDEX "SyncChange_workspaceId_seq_idx" ON "SyncChange"("workspaceId", "seq");
CREATE INDEX "SyncChange_workspaceId_entityType_entityId_idx" ON "SyncChange"("workspaceId", "entityType", "entityId");
CREATE INDEX "SyncReceipt_workspaceId_createdAt_idx" ON "SyncReceipt"("workspaceId", "createdAt");
CREATE INDEX "SyncClient_workspaceId_lastSeenSeq_idx" ON "SyncClient"("workspaceId", "lastSeenSeq");

-- The journal trigger advances the workspace clock and appends the change in
-- the same SQLite transaction as the business write.
CREATE TRIGGER "sync_Team_insert" AFTER INSERT ON "Team"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'team', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt", 'leadId', NEW."leadId"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Team_update" AFTER UPDATE ON "Team"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'team', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt", 'leadId', NEW."leadId"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Team_delete" AFTER DELETE ON "Team"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'team', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Company_insert" AFTER INSERT ON "Company"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'company', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'domain', NEW."domain", 'phone', NEW."phone", 'industry', NEW."industry", 'city', NEW."city", 'state', NEW."state", 'employeeCount', NEW."employeeCount", 'description', NEW."description", 'ownerId', NEW."ownerId", 'lastActivityAt', NEW."lastActivityAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Company_update" AFTER UPDATE ON "Company"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'company', NEW."id", CASE WHEN NEW."deletedAt" IS NOT NULL AND OLD."deletedAt" IS NULL THEN 'delete' ELSE 'upsert' END, json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'domain', NEW."domain", 'phone', NEW."phone", 'industry', NEW."industry", 'city', NEW."city", 'state', NEW."state", 'employeeCount', NEW."employeeCount", 'description', NEW."description", 'ownerId', NEW."ownerId", 'lastActivityAt', NEW."lastActivityAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Company_delete" AFTER DELETE ON "Company"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'company', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Contact_insert" AFTER INSERT ON "Contact"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'contact', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'firstName', NEW."firstName", 'lastName', NEW."lastName", 'email', NEW."email", 'phone', NEW."phone", 'title', NEW."title", 'city', NEW."city", 'state', NEW."state", 'address', NEW."address", 'isHomeowner', NEW."isHomeowner", 'lifecycleStage', NEW."lifecycleStage", 'leadStatus', NEW."leadStatus", 'ownerId', NEW."ownerId", 'companyId', NEW."companyId", 'lastActivityAt', NEW."lastActivityAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Contact_update" AFTER UPDATE ON "Contact"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'contact', NEW."id", CASE WHEN NEW."deletedAt" IS NOT NULL AND OLD."deletedAt" IS NULL THEN 'delete' ELSE 'upsert' END, json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'firstName', NEW."firstName", 'lastName', NEW."lastName", 'email', NEW."email", 'phone', NEW."phone", 'title', NEW."title", 'city', NEW."city", 'state', NEW."state", 'address', NEW."address", 'isHomeowner', NEW."isHomeowner", 'lifecycleStage', NEW."lifecycleStage", 'leadStatus', NEW."leadStatus", 'ownerId', NEW."ownerId", 'companyId', NEW."companyId", 'lastActivityAt', NEW."lastActivityAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Contact_delete" AFTER DELETE ON "Contact"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'contact', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Pipeline_insert" AFTER INSERT ON "Pipeline"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'pipeline', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'objectType', NEW."objectType", 'isDefault', NEW."isDefault", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Pipeline_update" AFTER UPDATE ON "Pipeline"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'pipeline', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'objectType', NEW."objectType", 'isDefault', NEW."isDefault", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Pipeline_delete" AFTER DELETE ON "Pipeline"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'pipeline', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Deal_insert" AFTER INSERT ON "Deal"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'deal', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'amount', NEW."amount", 'pipelineId', NEW."pipelineId", 'stageId', NEW."stageId", 'closeDate', NEW."closeDate", 'closedAt', NEW."closedAt", 'lostReason', NEW."lostReason", 'priority', NEW."priority", 'ownerId', NEW."ownerId", 'primaryContactId', NEW."primaryContactId", 'companyId', NEW."companyId", 'description', NEW."description", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Deal_update" AFTER UPDATE ON "Deal"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'deal', NEW."id", CASE WHEN NEW."deletedAt" IS NOT NULL AND OLD."deletedAt" IS NULL THEN 'delete' ELSE 'upsert' END, json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'amount', NEW."amount", 'pipelineId', NEW."pipelineId", 'stageId', NEW."stageId", 'closeDate', NEW."closeDate", 'closedAt', NEW."closedAt", 'lostReason', NEW."lostReason", 'priority', NEW."priority", 'ownerId', NEW."ownerId", 'primaryContactId', NEW."primaryContactId", 'companyId', NEW."companyId", 'description', NEW."description", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Deal_delete" AFTER DELETE ON "Deal"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'deal', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Ticket_insert" AFTER INSERT ON "Ticket"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'ticket', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'status', NEW."status", 'priority', NEW."priority", 'ownerId', NEW."ownerId", 'source', NEW."source", 'category', NEW."category", 'primaryContactId', NEW."primaryContactId", 'companyId', NEW."companyId", 'closedAt', NEW."closedAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Ticket_update" AFTER UPDATE ON "Ticket"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'ticket', NEW."id", CASE WHEN NEW."deletedAt" IS NOT NULL AND OLD."deletedAt" IS NULL THEN 'delete' ELSE 'upsert' END, json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'status', NEW."status", 'priority', NEW."priority", 'ownerId', NEW."ownerId", 'source', NEW."source", 'category', NEW."category", 'primaryContactId', NEW."primaryContactId", 'companyId', NEW."companyId", 'closedAt', NEW."closedAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'deletedAt', NEW."deletedAt", 'tags', NEW."tags", 'customFields', NEW."customFields", 'leadScore', NEW."leadScore", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Ticket_delete" AFTER DELETE ON "Ticket"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'ticket', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_TaskQueue_insert" AFTER INSERT ON "TaskQueue"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'taskQueue', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'createdAt', NEW."createdAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_TaskQueue_update" AFTER UPDATE ON "TaskQueue"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'taskQueue', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'createdAt', NEW."createdAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_TaskQueue_delete" AFTER DELETE ON "TaskQueue"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'taskQueue', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Task_insert" AFTER INSERT ON "Task"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'task', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'title', NEW."title", 'status', NEW."status", 'dueDate', NEW."dueDate", 'dueTime', NEW."dueTime", 'type', NEW."type", 'priority', NEW."priority", 'queueId', NEW."queueId", 'assigneeId', NEW."assigneeId", 'contactId', NEW."contactId", 'companyId', NEW."companyId", 'notes', NEW."notes", 'completedAt', NEW."completedAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Task_update" AFTER UPDATE ON "Task"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'task', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'title', NEW."title", 'status', NEW."status", 'dueDate', NEW."dueDate", 'dueTime', NEW."dueTime", 'type', NEW."type", 'priority', NEW."priority", 'queueId', NEW."queueId", 'assigneeId', NEW."assigneeId", 'contactId', NEW."contactId", 'companyId', NEW."companyId", 'notes', NEW."notes", 'completedAt', NEW."completedAt", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Task_delete" AFTER DELETE ON "Task"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'task', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Activity_insert" AFTER INSERT ON "Activity"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'activity', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'type', NEW."type", 'title', NEW."title", 'body', NEW."body", 'subject', NEW."subject", 'direction', NEW."direction", 'outcome', NEW."outcome", 'duration', NEW."duration", 'occurredAt', NEW."occurredAt", 'ownerId', NEW."ownerId", 'meta', NEW."meta", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Activity_update" AFTER UPDATE ON "Activity"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'activity', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'type', NEW."type", 'title', NEW."title", 'body', NEW."body", 'subject', NEW."subject", 'direction', NEW."direction", 'outcome', NEW."outcome", 'duration', NEW."duration", 'occurredAt', NEW."occurredAt", 'ownerId', NEW."ownerId", 'meta', NEW."meta", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'userModified', NEW."userModified", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Activity_delete" AFTER DELETE ON "Activity"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'activity', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_SavedView_insert" AFTER INSERT ON "SavedView"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'savedView', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'objectType', NEW."objectType", 'name', NEW."name", 'filters', NEW."filters", 'sort', NEW."sort", 'dir', NEW."dir", 'columns', NEW."columns", 'columnOrder', NEW."columnOrder", 'isDefault', NEW."isDefault", 'ownerId', NEW."ownerId", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_SavedView_update" AFTER UPDATE ON "SavedView"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'savedView', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'objectType', NEW."objectType", 'name', NEW."name", 'filters', NEW."filters", 'sort', NEW."sort", 'dir', NEW."dir", 'columns', NEW."columns", 'columnOrder', NEW."columnOrder", 'isDefault', NEW."isDefault", 'ownerId', NEW."ownerId", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_SavedView_delete" AFTER DELETE ON "SavedView"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'savedView', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_CustomField_insert" AFTER INSERT ON "CustomField"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'customField', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'objectType', NEW."objectType", 'key', NEW."key", 'label', NEW."label", 'type', NEW."type", 'options', NEW."options", 'required', NEW."required", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_CustomField_update" AFTER UPDATE ON "CustomField"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'customField', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'objectType', NEW."objectType", 'key', NEW."key", 'label', NEW."label", 'type', NEW."type", 'options', NEW."options", 'required', NEW."required", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_CustomField_delete" AFTER DELETE ON "CustomField"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'customField', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_EmailTemplate_insert" AFTER INSERT ON "EmailTemplate"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'emailTemplate', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'subject', NEW."subject", 'body', NEW."body", 'category', NEW."category", 'ownerId', NEW."ownerId", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_EmailTemplate_update" AFTER UPDATE ON "EmailTemplate"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'emailTemplate', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'subject', NEW."subject", 'body', NEW."body", 'category', NEW."category", 'ownerId', NEW."ownerId", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_EmailTemplate_delete" AFTER DELETE ON "EmailTemplate"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'emailTemplate', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Sequence_insert" AFTER INSERT ON "Sequence"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'sequence', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'status', NEW."status", 'ownerId', NEW."ownerId", 'settings', NEW."settings", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Sequence_update" AFTER UPDATE ON "Sequence"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'sequence', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'description', NEW."description", 'status', NEW."status", 'ownerId', NEW."ownerId", 'settings', NEW."settings", 'isSeed', NEW."isSeed", 'seedKey', NEW."seedKey", 'seedDate', NEW."seedDate", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Sequence_delete" AFTER DELETE ON "Sequence"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'sequence', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Product_insert" AFTER INSERT ON "Product"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'product', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'sku', NEW."sku", 'description', NEW."description", 'unitPriceMinor', NEW."unitPriceMinor", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'taxRateBasisPoints', NEW."taxRateBasisPoints", 'active', NEW."active", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Product_update" AFTER UPDATE ON "Product"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'product', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'name', NEW."name", 'sku', NEW."sku", 'description', NEW."description", 'unitPriceMinor', NEW."unitPriceMinor", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'taxRateBasisPoints', NEW."taxRateBasisPoints", 'active', NEW."active", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Product_delete" AFTER DELETE ON "Product"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'product', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Quote_insert" AFTER INSERT ON "Quote"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'quote', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'dealId', NEW."dealId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'notes', NEW."notes", 'validUntil', NEW."validUntil", 'approvalStatus', NEW."approvalStatus", 'approvedById', NEW."approvedById", 'approvedAt', NEW."approvedAt", 'sentAt', NEW."sentAt", 'acceptedAt', NEW."acceptedAt", 'publicToken', NEW."publicToken", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Quote_update" AFTER UPDATE ON "Quote"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'quote', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'dealId', NEW."dealId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'notes', NEW."notes", 'validUntil', NEW."validUntil", 'approvalStatus', NEW."approvalStatus", 'approvedById', NEW."approvedById", 'approvedAt', NEW."approvedAt", 'sentAt', NEW."sentAt", 'acceptedAt', NEW."acceptedAt", 'publicToken', NEW."publicToken", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Quote_delete" AFTER DELETE ON "Quote"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'quote', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Invoice_insert" AFTER INSERT ON "Invoice"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'invoice', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'dealId', NEW."dealId", 'quoteId', NEW."quoteId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'amountPaidMinor', NEW."amountPaidMinor", 'notes', NEW."notes", 'issuedAt', NEW."issuedAt", 'dueAt', NEW."dueAt", 'paidAt', NEW."paidAt", 'publicToken', NEW."publicToken", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Invoice_update" AFTER UPDATE ON "Invoice"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'invoice', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'dealId', NEW."dealId", 'quoteId', NEW."quoteId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'amountPaidMinor', NEW."amountPaidMinor", 'notes', NEW."notes", 'issuedAt', NEW."issuedAt", 'dueAt', NEW."dueAt", 'paidAt', NEW."paidAt", 'publicToken', NEW."publicToken", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Invoice_delete" AFTER DELETE ON "Invoice"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'invoice', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_CreditNote_insert" AFTER INSERT ON "CreditNote"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'creditNote', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'invoiceId', NEW."invoiceId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'notes', NEW."notes", 'issuedAt', NEW."issuedAt", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_CreditNote_update" AFTER UPDATE ON "CreditNote"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'creditNote', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'invoiceId', NEW."invoiceId", 'number', NEW."number", 'status', NEW."status", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'subtotalMinor', NEW."subtotalMinor", 'discountMinor', NEW."discountMinor", 'taxMinor', NEW."taxMinor", 'totalMinor', NEW."totalMinor", 'notes', NEW."notes", 'issuedAt', NEW."issuedAt", 'createdAt', NEW."createdAt", 'updatedAt', NEW."updatedAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_CreditNote_delete" AFTER DELETE ON "CreditNote"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'creditNote', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;

CREATE TRIGGER "sync_Payment_insert" AFTER INSERT ON "Payment"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'payment', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'invoiceId', NEW."invoiceId", 'amountMinor', NEW."amountMinor", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'method', NEW."method", 'reference', NEW."reference", 'notes', NEW."notes", 'receivedAt', NEW."receivedAt", 'createdById', NEW."createdById", 'createdAt', NEW."createdAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Payment_update" AFTER UPDATE ON "Payment"
WHEN NEW."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (NEW."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), NEW."workspaceId", "lastSeq", 'payment', NEW."id", 'upsert', json_object('id', NEW."id", 'workspaceId', NEW."workspaceId", 'invoiceId', NEW."invoiceId", 'amountMinor', NEW."amountMinor", 'currency', NEW."currency", 'currencyDecimals', NEW."currencyDecimals", 'method', NEW."method", 'reference', NEW."reference", 'notes', NEW."notes", 'receivedAt', NEW."receivedAt", 'createdById', NEW."createdById", 'createdAt', NEW."createdAt"), CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = NEW."workspaceId";
END;

CREATE TRIGGER "sync_Payment_delete" AFTER DELETE ON "Payment"
WHEN OLD."workspaceId" IS NOT NULL
BEGIN
  INSERT INTO "SyncState" ("workspaceId","lastSeq") VALUES (OLD."workspaceId", 1)
    ON CONFLICT("workspaceId") DO UPDATE SET "lastSeq" = "lastSeq" + 1;
  INSERT INTO "SyncChange" ("id","workspaceId","seq","entityType","entityId","operation","payload","createdAt")
    SELECT lower(hex(randomblob(16))), OLD."workspaceId", "lastSeq", 'payment', OLD."id", 'delete', NULL, CURRENT_TIMESTAMP
    FROM "SyncState" WHERE "workspaceId" = OLD."workspaceId";
END;
