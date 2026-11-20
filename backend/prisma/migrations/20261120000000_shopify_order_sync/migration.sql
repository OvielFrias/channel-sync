-- CreateTable
CREATE TABLE "ShopifyOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "integrationId" TEXT NOT NULL,
    "shopifyId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "processedAt" DATETIME NOT NULL,
    "shopifyUpdatedAt" DATETIME NOT NULL,
    "cancelledAt" DATETIME,
    "test" BOOLEAN NOT NULL,
    "customerId" TEXT,
    "customerRedacted" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL,
    CONSTRAINT "ShopifyOrder_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopifyOrderLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "shopifyId" TEXT NOT NULL,
    "variantId" TEXT,
    "productId" TEXT,
    "quantity" INTEGER NOT NULL,
    "discountedSubtotal" TEXT NOT NULL,
    "isGiftCard" BOOLEAN NOT NULL,
    "unitCost" TEXT,
    "costSource" TEXT NOT NULL,
    CONSTRAINT "ShopifyOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ShopifyOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopifyRefund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "shopifyId" TEXT NOT NULL,
    "processedAt" DATETIME NOT NULL,
    "standaloneAmount" TEXT NOT NULL,
    "shippingAmount" TEXT NOT NULL,
    "taxAmount" TEXT NOT NULL,
    CONSTRAINT "ShopifyRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "ShopifyOrder" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopifyRefundLine" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "refundId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "shopifyId" TEXT,
    "orderLineId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "subtotal" TEXT NOT NULL,
    CONSTRAINT "ShopifyRefundLine_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "ShopifyRefund" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShopifyRefundLine_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "ShopifyOrderLine" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopifyOrderSync" (
    "integrationId" TEXT NOT NULL PRIMARY KEY,
    "readAllOrdersGranted" BOOLEAN NOT NULL,
    "backfillComplete" BOOLEAN NOT NULL,
    "historyComplete" BOOLEAN NOT NULL,
    "oldestOrderAt" DATETIME,
    "lastSyncCursor" DATETIME NOT NULL,
    CONSTRAINT "ShopifyOrderSync_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ShopifyOrder_integrationId_processedAt_idx" ON "ShopifyOrder"("integrationId", "processedAt");

-- CreateIndex
CREATE INDEX "ShopifyOrder_integrationId_customerId_processedAt_idx" ON "ShopifyOrder"("integrationId", "customerId", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyOrder_integrationId_shopifyId_key" ON "ShopifyOrder"("integrationId", "shopifyId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyOrderLine_orderId_shopifyId_key" ON "ShopifyOrderLine"("orderId", "shopifyId");

-- CreateIndex
CREATE INDEX "ShopifyRefund_processedAt_idx" ON "ShopifyRefund"("processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyRefund_orderId_shopifyId_key" ON "ShopifyRefund"("orderId", "shopifyId");

-- CreateIndex
CREATE INDEX "ShopifyRefundLine_orderLineId_idx" ON "ShopifyRefundLine"("orderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "ShopifyRefundLine_refundId_sourceKey_key" ON "ShopifyRefundLine"("refundId", "sourceKey");
