-- CreateTable
CREATE TABLE "SyncBaseVersion" (
    "workspaceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncBaseVersion_pkey" PRIMARY KEY ("workspaceId","entityType","entityId")
);

-- CreateIndex
CREATE INDEX "SyncBaseVersion_workspaceId_updatedAt_idx" ON "SyncBaseVersion"("workspaceId", "updatedAt");

-- CreateTable
CREATE TABLE "SyncConflict" (
    "workspaceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "payload" TEXT,
    "baseVersion" TEXT,
    "serverVersion" TEXT,
    "serverRow" TEXT,
    "error" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncConflict_pkey" PRIMARY KEY ("workspaceId","entityType","entityId")
);

-- CreateIndex
CREATE INDEX "SyncConflict_workspaceId_createdAt_idx" ON "SyncConflict"("workspaceId", "createdAt");
