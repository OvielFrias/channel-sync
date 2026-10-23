-- Meta connections move from one install-wide "agency" row to one row per organization.
-- The agency token goes to the organization that owns every client with a Meta integration,
-- but only when exactly one organization owns them. Otherwise it is dropped and an OWNER or
-- ADMIN of each organization reconnects. Pending OAuth states (10-minute, single-use) follow
-- the same rule, since they were started for that agency connection.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TEMP TABLE "meta_owner" AS
SELECT MIN(c."organizationId") AS "organizationId"
FROM "Integration" i JOIN "Client" c ON c."id" = i."clientId"
WHERE i."platform" = 'meta_ads'
GROUP BY i."platform"
HAVING COUNT(DISTINCT c."organizationId") = 1;

CREATE TABLE "new_MetaOAuthState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "stateHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MetaOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MetaOAuthState_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MetaOAuthState" ("id", "stateHash", "userId", "organizationId", "expiresAt", "createdAt")
SELECT s."id", s."stateHash", s."userId", o."organizationId", s."expiresAt", s."createdAt"
FROM "MetaOAuthState" s, "meta_owner" o;
DROP TABLE "MetaOAuthState";
ALTER TABLE "new_MetaOAuthState" RENAME TO "MetaOAuthState";
CREATE UNIQUE INDEX "MetaOAuthState_stateHash_key" ON "MetaOAuthState"("stateHash");
CREATE INDEX "MetaOAuthState_expiresAt_idx" ON "MetaOAuthState"("expiresAt");
CREATE INDEX "MetaOAuthState_organizationId_idx" ON "MetaOAuthState"("organizationId");

CREATE TABLE "new_MetaConnection" (
    "organizationId" TEXT NOT NULL PRIMARY KEY,
    "encryptedAccessToken" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MetaConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MetaConnection" ("organizationId", "encryptedAccessToken", "name", "expiresAt", "createdAt", "updatedAt")
SELECT o."organizationId", m."encryptedAccessToken", m."name", m."expiresAt", m."createdAt", m."updatedAt"
FROM "MetaConnection" m, "meta_owner" o
WHERE m."id" = 'agency';
DROP TABLE "MetaConnection";
ALTER TABLE "new_MetaConnection" RENAME TO "MetaConnection";

DROP TABLE "meta_owner";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
