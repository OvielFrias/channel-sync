CREATE TABLE "Organization" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "OrganizationMembership" (
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("userId", "organizationId"),
    CONSTRAINT "OrganizationMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OrganizationMembership_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "OrganizationMembership_organizationId_idx" ON "OrganizationMembership"("organizationId");

-- Preserve the existing deployment as one organization. Existing client assignments
-- become ANALYST memberships; platform admins become OWNERs without losing their role.
INSERT INTO "Organization" ("id", "name", "updatedAt") VALUES ('org-move-fwd', 'Move Fwd', CURRENT_TIMESTAMP);
INSERT INTO "OrganizationMembership" ("userId", "organizationId", "role")
SELECT "id", 'org-move-fwd', 'OWNER' FROM "User" WHERE "role" = 'ADMIN';
INSERT INTO "OrganizationMembership" ("userId", "organizationId", "role")
SELECT DISTINCT "userId", 'org-move-fwd', 'ANALYST' FROM "ClientMembership"
WHERE "userId" NOT IN (SELECT "userId" FROM "OrganizationMembership");

-- Rebuild only Client so new clients must supply an explicit organization.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Client" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reportingTimezone" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Client_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Client" ("id", "organizationId", "name", "reportingTimezone", "createdAt", "updatedAt")
SELECT "id", 'org-move-fwd', "name", "reportingTimezone", "createdAt", "updatedAt" FROM "Client";
DROP TABLE "Client";
ALTER TABLE "new_Client" RENAME TO "Client";
CREATE INDEX "Client_organizationId_idx" ON "Client"("organizationId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
