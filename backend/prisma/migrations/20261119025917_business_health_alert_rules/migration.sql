-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_StockAlertRule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "productKey" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL DEFAULT 'STOCK_UNITS',
    "thresholdUnits" INTEGER,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StockAlertRule_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_StockAlertRule" ("clientId", "createdAt", "enabled", "id", "productKey", "thresholdUnits", "updatedAt") SELECT "clientId", "createdAt", "enabled", "id", "productKey", "thresholdUnits", "updatedAt" FROM "StockAlertRule";
DROP TABLE "StockAlertRule";
ALTER TABLE "new_StockAlertRule" RENAME TO "StockAlertRule";
CREATE INDEX "StockAlertRule_clientId_enabled_idx" ON "StockAlertRule"("clientId", "enabled");
CREATE UNIQUE INDEX "StockAlertRule_clientId_type_productKey_key" ON "StockAlertRule"("clientId", "type", "productKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
