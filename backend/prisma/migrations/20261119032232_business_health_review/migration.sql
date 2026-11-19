-- CreateTable
CREATE TABLE "ClientExpenseReplacement" (
    "originalId" TEXT NOT NULL PRIMARY KEY,
    "successorId" TEXT NOT NULL,
    "terms" JSONB NOT NULL,
    CONSTRAINT "ClientExpenseReplacement_originalId_fkey" FOREIGN KEY ("originalId") REFERENCES "ClientExpense" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ClientExpenseReplacement_successorId_fkey" FOREIGN KEY ("successorId") REFERENCES "ClientExpense" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BusinessHealthSnapshot" (
    "clientId" TEXT NOT NULL PRIMARY KEY,
    "reportingTimezone" TEXT NOT NULL,
    "computedAt" DATETIME NOT NULL,
    "runwayAvailable" BOOLEAN NOT NULL,
    "comparisonAvailable" BOOLEAN NOT NULL,
    "lowRunwayCount" INTEGER NOT NULL,
    "belowBreakEven" BOOLEAN NOT NULL,
    "isEstimate" BOOLEAN NOT NULL,
    "read" JSONB NOT NULL,
    "breakEvenInputs" JSONB,
    CONSTRAINT "BusinessHealthSnapshot_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BusinessHealthMetaSync" (
    "integrationId" TEXT NOT NULL PRIMARY KEY,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "succeeded" BOOLEAN NOT NULL,
    "days" JSONB NOT NULL,
    CONSTRAINT "BusinessHealthMetaSync_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientExpenseReplacement_successorId_key" ON "ClientExpenseReplacement"("successorId");
