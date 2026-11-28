-- The order a Shopify refund event refunds.
ALTER TABLE "Metric" ADD COLUMN "parentKey" TEXT;
CREATE INDEX "Metric_integrationId_parentKey_idx" ON "Metric"("integrationId", "parentKey");
