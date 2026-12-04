-- CreateTable
CREATE TABLE "PasswordResetLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PasswordResetLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetLink_userId_key" ON "PasswordResetLink"("userId");

-- CreateIndex
CREATE INDEX "PasswordResetLink_expiresAt_idx" ON "PasswordResetLink"("expiresAt");
