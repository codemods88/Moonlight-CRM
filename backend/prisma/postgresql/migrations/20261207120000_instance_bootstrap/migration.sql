-- One-shot instance bootstrap state, fenced by a claim token.
CREATE TABLE "InstanceBootstrap" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'claiming',
    "claimToken" TEXT,
    "claimedAt" TIMESTAMP(3),
    "claimExpiresAt" TIMESTAMP(3),
    "workspaceId" TEXT,
    "completedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InstanceBootstrap_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InstanceBootstrap_workspaceId_key" ON "InstanceBootstrap"("workspaceId");
CREATE INDEX "InstanceBootstrap_status_claimExpiresAt_idx" ON "InstanceBootstrap"("status", "claimExpiresAt");
