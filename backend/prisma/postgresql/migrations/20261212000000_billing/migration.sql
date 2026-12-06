-- Stripe subscription state on the workspace plan. Nullable fields keep
-- self-hosted and manually assigned plans working unchanged.
ALTER TABLE "WorkspacePlan" ADD COLUMN "provider" TEXT;
ALTER TABLE "WorkspacePlan" ADD COLUMN "providerCustomerId" TEXT;
ALTER TABLE "WorkspacePlan" ADD COLUMN "providerSubscriptionId" TEXT;
ALTER TABLE "WorkspacePlan" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "WorkspacePlan" ADD COLUMN "currentPeriodEnd" TIMESTAMP(3);
ALTER TABLE "WorkspacePlan" ADD COLUMN "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "WorkspacePlan_providerSubscriptionId_key" ON "WorkspacePlan"("providerSubscriptionId");
CREATE INDEX "WorkspacePlan_providerCustomerId_idx" ON "WorkspacePlan"("providerCustomerId");
