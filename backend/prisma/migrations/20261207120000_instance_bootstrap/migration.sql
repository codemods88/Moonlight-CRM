-- One-shot instance bootstrap state, fenced by a claim token.
CREATE TABLE "InstanceBootstrap" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "status" TEXT NOT NULL DEFAULT 'claiming',
    "claimToken" TEXT,
    "claimedAt" DATETIME,
    "claimExpiresAt" DATETIME,
    "workspaceId" TEXT,
    "completedAt" DATETIME,
    "lastError" TEXT,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "InstanceBootstrap_workspaceId_key" ON "InstanceBootstrap"("workspaceId");
CREATE INDEX "InstanceBootstrap_status_claimExpiresAt_idx" ON "InstanceBootstrap"("status", "claimExpiresAt");
