-- A ShopifyCredential row with null clientId/encryptedClientSecret means the
-- store uses the agency-wide platform app (SHOPIFY_APP_CLIENT_ID/SECRET).
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ShopifyCredential" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "integrationId" TEXT NOT NULL,
    "clientId" TEXT,
    "encryptedClientSecret" TEXT,
    "encryptedAccessToken" TEXT,
    "grantedScopes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ShopifyCredential_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ShopifyCredential" ("id", "integrationId", "clientId", "encryptedClientSecret", "encryptedAccessToken", "grantedScopes", "createdAt", "updatedAt")
SELECT "id", "integrationId", "clientId", "encryptedClientSecret", "encryptedAccessToken", "grantedScopes", "createdAt", "updatedAt" FROM "ShopifyCredential";
DROP TABLE "ShopifyCredential";
ALTER TABLE "new_ShopifyCredential" RENAME TO "ShopifyCredential";
CREATE UNIQUE INDEX "ShopifyCredential_integrationId_key" ON "ShopifyCredential"("integrationId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
