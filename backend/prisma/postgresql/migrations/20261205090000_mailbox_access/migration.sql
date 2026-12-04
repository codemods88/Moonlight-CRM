-- CreateTable
CREATE TABLE "public"."MailboxAccess" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'view',
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailboxAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailboxAccess_mailboxId_userId_key" ON "public"."MailboxAccess"("mailboxId", "userId");

-- CreateIndex
CREATE INDEX "MailboxAccess_workspaceId_userId_idx" ON "public"."MailboxAccess"("workspaceId", "userId");

-- AddForeignKey
ALTER TABLE "public"."MailboxAccess" ADD CONSTRAINT "MailboxAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."MailboxAccess" ADD CONSTRAINT "MailboxAccess_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "public"."Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."MailboxAccess" ADD CONSTRAINT "MailboxAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve current inbox visibility on upgrade: every active non-Super-Admin
-- receives reply access to mailboxes that already exist. New mailboxes start
-- with no user assignments and are visible only to Super Admins.
INSERT INTO "public"."MailboxAccess" ("id", "workspaceId", "mailboxId", "userId", "accessLevel", "createdAt", "updatedAt")
SELECT
    'mba_' || md5(random()::text || clock_timestamp()::text),
    m."workspaceId",
    m."id",
    u."id",
    'reply',
    NOW(),
    NOW()
FROM "public"."Mailbox" m
JOIN "public"."User" u ON u."workspaceId" = m."workspaceId"
WHERE u."disabledAt" IS NULL AND u."role" <> 'super_admin';
