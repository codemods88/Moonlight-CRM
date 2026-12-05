-- Instance-wide backup policy and run history. Backups contain every workspace,
-- so these tables are not tenant-scoped.

CREATE TABLE "BackupPolicy" (
    "id" TEXT NOT NULL,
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
    "lastDailyAt" TIMESTAMP(3),
    "lastWeeklyAt" TIMESTAMP(3),
    "lastMonthlyAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BackupPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BackupRun" (
    "id" TEXT NOT NULL,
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
    "verifiedAt" TIMESTAMP(3),
    "verificationError" TEXT,
    "error" TEXT,
    "createdById" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "prunedAt" TIMESTAMP(3),
    CONSTRAINT "BackupRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BackupRun_startedAt_idx" ON "BackupRun"("startedAt");
CREATE INDEX "BackupRun_trigger_startedAt_idx" ON "BackupRun"("trigger", "startedAt");
