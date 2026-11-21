-- CreateTable
CREATE TABLE "ShopifyRedactedOrder" (
    "integrationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("integrationId", "orderId"),
    CONSTRAINT "ShopifyRedactedOrder_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShopifyDataRequest" (
    "integrationId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "customerId" TEXT,
    "requestedOrderIds" TEXT NOT NULL,
    "exportedAt" DATETIME,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("integrationId", "requestId"),
    CONSTRAINT "ShopifyDataRequest_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "ShopifyCredential" ADD COLUMN "shopifyShopId" TEXT;
