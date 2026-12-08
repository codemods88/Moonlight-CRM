-- AI provider diagnostics: status, host, model and safe error text only.
CREATE TABLE "AiProviderState" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "lastCheckedAt" DATETIME,
    "lastCheckOk" BOOLEAN,
    "lastCheckStatus" INTEGER,
    "lastCheckHost" TEXT,
    "lastCheckModel" TEXT,
    "lastCheckError" TEXT,
    "lastFailureAt" DATETIME,
    "lastFailureStatus" INTEGER,
    "lastFailureHost" TEXT,
    "lastFailureModel" TEXT,
    "lastFailureError" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AiProviderState_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
