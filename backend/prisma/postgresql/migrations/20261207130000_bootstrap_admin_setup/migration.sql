-- Bind the first Super Admin to the configured owner and require MFA before CRM access.
ALTER TABLE "User" ADD COLUMN "bootstrapSetupRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "bootstrapSetupCompletedAt" TIMESTAMP(3);

ALTER TABLE "InstanceBootstrap" ADD COLUMN "adminUserId" TEXT;
ALTER TABLE "InstanceBootstrap" ADD COLUMN "setupTokenConsumedAt" TIMESTAMP(3);
