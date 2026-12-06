-- CreateTable
CREATE TABLE "SyncState" (
    "workspaceId" TEXT NOT NULL,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncState_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "SyncChange" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "payload" TEXT,
    "actorId" TEXT,
    "clientId" TEXT,
    "clientOpId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncReceipt" (
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "opId" TEXT NOT NULL,
    "seq" INTEGER,
    "status" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncReceipt_pkey" PRIMARY KEY ("workspaceId","clientId","opId")
);

-- CreateTable
CREATE TABLE "SyncClient" (
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastSeenSeq" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3),
    "platform" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SyncClient_pkey" PRIMARY KEY ("workspaceId","clientId")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyncChange_workspaceId_seq_key" ON "SyncChange"("workspaceId", "seq");
CREATE INDEX "SyncChange_workspaceId_seq_idx" ON "SyncChange"("workspaceId", "seq");
CREATE INDEX "SyncChange_workspaceId_entityType_entityId_idx" ON "SyncChange"("workspaceId", "entityType", "entityId");
CREATE INDEX "SyncReceipt_workspaceId_createdAt_idx" ON "SyncReceipt"("workspaceId", "createdAt");
CREATE INDEX "SyncClient_workspaceId_lastSeenSeq_idx" ON "SyncClient"("workspaceId", "lastSeenSeq");

-- The journal trigger advances the workspace clock and appends the change in
-- the same PostgreSQL transaction as the business write.
CREATE OR REPLACE FUNCTION "moonlight_sync_capture"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  workspace_id TEXT;
  entity_id TEXT;
  operation TEXT;
  payload TEXT;
  sequence INTEGER;
  entity_type TEXT;
BEGIN
  entity_type := TG_ARGV[0];

  IF TG_OP = 'DELETE' THEN
    workspace_id := OLD."workspaceId";
    entity_id := OLD."id";
    operation := 'delete';
    payload := NULL;
  ELSE
    workspace_id := NEW."workspaceId";
    entity_id := NEW."id";
    operation := 'upsert';
    IF TG_OP = 'UPDATE'
       AND (to_jsonb(NEW)->>'deletedAt') IS NOT NULL
       AND (to_jsonb(OLD)->>'deletedAt') IS NULL THEN
      operation := 'delete';
    END IF;
    payload := to_jsonb(NEW)::text;
  END IF;

  IF workspace_id IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO "SyncState" ("workspaceId", "lastSeq", "updatedAt")
  VALUES (workspace_id, 1, CURRENT_TIMESTAMP)
  ON CONFLICT ("workspaceId") DO UPDATE
  SET "lastSeq" = "SyncState"."lastSeq" + 1, "updatedAt" = CURRENT_TIMESTAMP;

  SELECT "lastSeq" INTO sequence FROM "SyncState" WHERE "workspaceId" = workspace_id;

  INSERT INTO "SyncChange" ("id", "workspaceId", "seq", "entityType", "entityId", "operation", "payload", "createdAt")
  VALUES (gen_random_uuid()::text, workspace_id, sequence, entity_type, entity_id, operation, payload, CURRENT_TIMESTAMP);

  RETURN NULL;
END;
$$;

CREATE TRIGGER "sync_Team_change" AFTER INSERT OR UPDATE OR DELETE ON "Team"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('team');

CREATE TRIGGER "sync_Company_change" AFTER INSERT OR UPDATE OR DELETE ON "Company"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('company');

CREATE TRIGGER "sync_Contact_change" AFTER INSERT OR UPDATE OR DELETE ON "Contact"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('contact');

CREATE TRIGGER "sync_Pipeline_change" AFTER INSERT OR UPDATE OR DELETE ON "Pipeline"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('pipeline');

CREATE TRIGGER "sync_Deal_change" AFTER INSERT OR UPDATE OR DELETE ON "Deal"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('deal');

CREATE TRIGGER "sync_Ticket_change" AFTER INSERT OR UPDATE OR DELETE ON "Ticket"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('ticket');

CREATE TRIGGER "sync_TaskQueue_change" AFTER INSERT OR UPDATE OR DELETE ON "TaskQueue"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('taskQueue');

CREATE TRIGGER "sync_Task_change" AFTER INSERT OR UPDATE OR DELETE ON "Task"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('task');

CREATE TRIGGER "sync_Activity_change" AFTER INSERT OR UPDATE OR DELETE ON "Activity"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('activity');

CREATE TRIGGER "sync_SavedView_change" AFTER INSERT OR UPDATE OR DELETE ON "SavedView"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('savedView');

CREATE TRIGGER "sync_CustomField_change" AFTER INSERT OR UPDATE OR DELETE ON "CustomField"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('customField');

CREATE TRIGGER "sync_EmailTemplate_change" AFTER INSERT OR UPDATE OR DELETE ON "EmailTemplate"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('emailTemplate');

CREATE TRIGGER "sync_Sequence_change" AFTER INSERT OR UPDATE OR DELETE ON "Sequence"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('sequence');

CREATE TRIGGER "sync_Product_change" AFTER INSERT OR UPDATE OR DELETE ON "Product"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('product');

CREATE TRIGGER "sync_Quote_change" AFTER INSERT OR UPDATE OR DELETE ON "Quote"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('quote');

CREATE TRIGGER "sync_Invoice_change" AFTER INSERT OR UPDATE OR DELETE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('invoice');

CREATE TRIGGER "sync_CreditNote_change" AFTER INSERT OR UPDATE OR DELETE ON "CreditNote"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('creditNote');

CREATE TRIGGER "sync_Payment_change" AFTER INSERT OR UPDATE OR DELETE ON "Payment"
FOR EACH ROW EXECUTE FUNCTION "moonlight_sync_capture"('payment');
