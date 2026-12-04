-- AlterTable
ALTER TABLE "public"."Team" ADD COLUMN     "leadId" TEXT;

-- CreateIndex
CREATE INDEX "Team_leadId_idx" ON "public"."Team"("leadId");

-- AddForeignKey
ALTER TABLE "public"."Team" ADD CONSTRAINT "Team_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
