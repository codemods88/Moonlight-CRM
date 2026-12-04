-- CreateTable
CREATE TABLE "MailboxAccess" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'view',
    "grantedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MailboxAccess_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAccess_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailboxAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "MailboxAccess_mailboxId_userId_key" ON "MailboxAccess"("mailboxId", "userId");

-- CreateIndex
CREATE INDEX "MailboxAccess_workspaceId_userId_idx" ON "MailboxAccess"("workspaceId", "userId");

-- Preserve current inbox visibility on upgrade: every active non-Super-Admin
-- receives reply access to mailboxes that already exist. New mailboxes start
-- with no user assignments and are visible only to Super Admins.
INSERT INTO "MailboxAccess" ("id", "workspaceId", "mailboxId", "userId", "accessLevel", "createdAt", "updatedAt")
SELECT
    'mba_' || lower(hex(randomblob(12))),
    m."workspaceId",
    m."id",
    u."id",
    'reply',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Mailbox" m
JOIN "User" u ON u."workspaceId" = m."workspaceId"
WHERE u."disabledAt" IS NULL AND u."role" <> 'super_admin';
