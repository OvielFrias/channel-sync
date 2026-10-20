-- CreateTable
CREATE TABLE "AppSetting" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'instance',
    "metaAppId" TEXT,
    "encryptedMetaAppSecret" TEXT,
    "metaLoginConfigId" TEXT,
    "updatedAt" DATETIME NOT NULL
);
