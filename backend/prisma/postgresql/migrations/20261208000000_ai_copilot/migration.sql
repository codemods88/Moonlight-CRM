-- AI Copilot: durable, confirmation-gated proposals for AI-generated writes.
CREATE TABLE "AiProposal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payload" TEXT NOT NULL,
    "rationale" TEXT,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "confirmedById" TEXT,
    "resultType" TEXT,
    "resultId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiProposal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiProposal_workspaceId_status_idx" ON "AiProposal"("workspaceId", "status");
CREATE INDEX "AiProposal_workspaceId_createdById_idx" ON "AiProposal"("workspaceId", "createdById");

ALTER TABLE "AiProposal" ADD CONSTRAINT "AiProposal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
