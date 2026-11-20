ALTER TABLE "ClientExpense" ADD COLUMN "category" TEXT NOT NULL DEFAULT 'OTHER';

-- Expire snapshots produced before refunds were recognized on their processed day.
ALTER TABLE "BusinessHealthSnapshot" ADD COLUMN "formulaVersion" INTEGER NOT NULL DEFAULT 1;
