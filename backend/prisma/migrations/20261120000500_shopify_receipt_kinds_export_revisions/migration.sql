-- Receipts are typed, so a Shopify delivery id and a data request id cannot collide.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ShopifyWebhookDelivery" (
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("shop", "kind", "webhookId")
);
INSERT INTO "new_ShopifyWebhookDelivery" ("shop", "kind", "webhookId", "topic", "createdAt")
SELECT "shop",
    CASE WHEN "topic" = 'customers/data_request' AND "webhookId" LIKE 'data_request:%' THEN 'data_request' ELSE 'delivery' END,
    CASE WHEN "topic" = 'customers/data_request' AND "webhookId" LIKE 'data_request:%' THEN substr("webhookId", 14) ELSE "webhookId" END,
    "topic", "createdAt"
FROM "ShopifyWebhookDelivery";
DROP TABLE "ShopifyWebhookDelivery";
ALTER TABLE "new_ShopifyWebhookDelivery" RENAME TO "ShopifyWebhookDelivery";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- The digest of the last downloaded export of a data request.
ALTER TABLE "ShopifyDataRequest" ADD COLUMN "exportRevision" TEXT;
