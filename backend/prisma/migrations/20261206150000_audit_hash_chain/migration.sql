-- Tamper-evident audit hash chain.
ALTER TABLE "AuditLog" ADD COLUMN "sequence" INTEGER;
ALTER TABLE "AuditLog" ADD COLUMN "prevHash" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "hash" TEXT;

CREATE TABLE "AuditChain" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "lastSequence" INTEGER NOT NULL DEFAULT 0,
    "lastHash" TEXT,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "AuditLog_workspaceId_sequence_key" ON "AuditLog"("workspaceId", "sequence");
