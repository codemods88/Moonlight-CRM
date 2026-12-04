-- AlterTable
ALTER TABLE "public"."Workspace" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE "public"."Workspace" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'America/Los_Angeles';
ALTER TABLE "public"."Workspace" ADD COLUMN "dateFormat" TEXT NOT NULL DEFAULT 'MMM d, yyyy';
ALTER TABLE "public"."Workspace" ADD COLUMN "timeFormat" TEXT NOT NULL DEFAULT '12h';
ALTER TABLE "public"."Workspace" ADD COLUMN "weekStartsOn" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "public"."Workspace" ADD COLUMN "currencyDecimals" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "public"."Workspace" ADD COLUMN "thousandsSeparator" TEXT NOT NULL DEFAULT ',';
ALTER TABLE "public"."Workspace" ADD COLUMN "decimalSeparator" TEXT NOT NULL DEFAULT '.';
ALTER TABLE "public"."Workspace" ADD COLUMN "currencyPosition" TEXT NOT NULL DEFAULT 'before';
ALTER TABLE "public"."Workspace" ADD COLUMN "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "public"."Workspace" ADD COLUMN "brandColor" TEXT NOT NULL DEFAULT '#FF7A59';
ALTER TABLE "public"."Workspace" ADD COLUMN "logoDataUrl" TEXT;
ALTER TABLE "public"."Workspace" ADD COLUMN "notifyDealAssigned" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "public"."Workspace" ADD COLUMN "notifyTaskDue" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "public"."Workspace" ADD COLUMN "notifyInbox" BOOLEAN NOT NULL DEFAULT true;
