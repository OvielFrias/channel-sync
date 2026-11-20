-- CreateTable
CREATE TABLE "ShopifyRedactedCustomer" (
    "integrationId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("integrationId", "customerId"),
    CONSTRAINT "ShopifyRedactedCustomer_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
