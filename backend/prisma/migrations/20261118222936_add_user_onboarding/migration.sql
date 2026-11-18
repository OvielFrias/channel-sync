-- CreateTable
CREATE TABLE "UserOnboarding" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "tutorialVersion" INTEGER NOT NULL DEFAULT 1,
    "dismissedAt" DATETIME,
    "completedAt" DATETIME,
    "restartedAt" DATETIME,
    "lastStep" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserOnboarding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
