-- AI provider diagnostics: status, host, model and safe error text only.
CREATE TABLE "AiProviderState" (
    "workspaceId" TEXT NOT NULL,
    "lastCheckedAt" TIMESTAMP(3),
    "lastCheckOk" BOOLEAN,
    "lastCheckStatus" INTEGER,
    "lastCheckHost" TEXT,
    "lastCheckModel" TEXT,
    "lastCheckError" TEXT,
    "lastFailureAt" TIMESTAMP(3),
    "lastFailureStatus" INTEGER,
    "lastFailureHost" TEXT,
    "lastFailureModel" TEXT,
    "lastFailureError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiProviderState_pkey" PRIMARY KEY ("workspaceId")
);

ALTER TABLE "AiProviderState" ADD CONSTRAINT "AiProviderState_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
