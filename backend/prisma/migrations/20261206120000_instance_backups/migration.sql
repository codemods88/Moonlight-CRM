-- Instance-wide backup policy and run history. Backups contain every workspace,
-- so these tables are not tenant-scoped.

CREATE TABLE "BackupPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "dailyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "dailyHour" INTEGER NOT NULL DEFAULT 2,
    "dailyRetention" INTEGER NOT NULL DEFAULT 30,
    "weeklyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "weeklyDay" INTEGER NOT NULL DEFAULT 0,
    "weeklyRetention" INTEGER NOT NULL DEFAULT 12,
    "monthlyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "monthlyDay" INTEGER NOT NULL DEFAULT 1,
    "monthlyRetention" INTEGER NOT NULL DEFAULT 12,
    "copyToRemote" BOOLEAN NOT NULL DEFAULT false,
    "encrypt" BOOLEAN NOT NULL DEFAULT false,
    "lastDailyAt" DATETIME,
    "lastWeeklyAt" DATETIME,
    "lastMonthlyAt" DATETIME,
    "lastSuccessAt" DATETIME,
    "lastError" TEXT,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "BackupRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "filename" TEXT,
    "path" TEXT,
    "attachmentsPath" TEXT,
    "remotePath" TEXT,
    "remoteAttachmentsPath" TEXT,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "attachmentsIncluded" BOOLEAN NOT NULL DEFAULT false,
    "encrypted" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" DATETIME,
    "verificationError" TEXT,
    "error" TEXT,
    "createdById" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    "prunedAt" DATETIME
);

CREATE INDEX "BackupRun_startedAt_idx" ON "BackupRun"("startedAt");
CREATE INDEX "BackupRun_trigger_startedAt_idx" ON "BackupRun"("trigger", "startedAt");
