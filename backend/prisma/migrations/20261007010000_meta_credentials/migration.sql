-- AlterTable
ALTER TABLE "Integration" ADD COLUMN "currency" TEXT;

-- CreateTable
CREATE TABLE "MetaConnection" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'agency',
    "encryptedAccessToken" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
