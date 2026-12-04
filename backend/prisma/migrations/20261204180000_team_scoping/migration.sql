-- Optional per-team record visibility for non-admin workspace members.
ALTER TABLE "Workspace" ADD COLUMN "teamScoping" BOOLEAN NOT NULL DEFAULT false;
