-- Classify why a change was refused ("conflict", "validation", "dependency").
ALTER TABLE "SyncConflict" ADD COLUMN "reason" TEXT NOT NULL DEFAULT 'conflict';
