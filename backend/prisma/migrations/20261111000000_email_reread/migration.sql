-- Read every email's content once more, for the cleaner Omnisend preview and the new plain-text rule.
-- Approved tags (format, intent, productIds, reviewedAt) are not touched.
UPDATE "EmailActivity" SET "contentCheckedAt" = NULL;
