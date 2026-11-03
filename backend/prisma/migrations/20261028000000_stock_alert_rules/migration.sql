-- CreateTable
CREATE TABLE "StockAlertRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "productKey" TEXT NOT NULL DEFAULT '',
    "thresholdUnits" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StockAlertRule_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable: the series subject and the resolution state of an alert. Existing rows keep
-- resolvedAt NULL, which reads as "still open".
ALTER TABLE "Notification" ADD COLUMN "subjectKey" TEXT;
ALTER TABLE "Notification" ADD COLUMN "resolvedAt" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "StockAlertRule_clientId_productKey_key" ON "StockAlertRule"("clientId", "productKey");

-- CreateIndex
CREATE INDEX "StockAlertRule_clientId_enabled_idx" ON "StockAlertRule"("clientId", "enabled");

-- CreateIndex
CREATE INDEX "Notification_clientId_resolvedAt_idx" ON "Notification"("clientId", "resolvedAt");
