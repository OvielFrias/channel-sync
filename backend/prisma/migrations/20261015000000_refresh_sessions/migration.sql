-- Preserve each existing login as its own session. Keep consumed token hashes
-- so logout/replay can revoke successors after refresh rotation.
CREATE TABLE "new_RefreshToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "usedAt" DATETIME,
    "userId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_RefreshToken" ("id", "tokenHash", "sessionId", "userId", "expiresAt", "createdAt")
SELECT "id", "tokenHash", "id", "userId",
    -- Native Prisma stored epoch milliseconds; libsql uses ISO text comparisons.
    CASE WHEN typeof("expiresAt") IN ('integer', 'real')
      THEN strftime('%Y-%m-%dT%H:%M:%f+00:00', "expiresAt" / 1000.0, 'unixepoch')
      ELSE "expiresAt" END,
    "createdAt"
FROM "RefreshToken";
DROP TABLE "RefreshToken";
ALTER TABLE "new_RefreshToken" RENAME TO "RefreshToken";
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX "RefreshToken_sessionId_idx" ON "RefreshToken"("sessionId");
