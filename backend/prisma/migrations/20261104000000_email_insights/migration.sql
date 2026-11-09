-- AlterTable
ALTER TABLE "EmailActivity" ADD COLUMN "sentAt" DATETIME;
ALTER TABLE "EmailActivity" ADD COLUMN "audiences" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "linkHandles" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "contentCheckedAt" DATETIME;
ALTER TABLE "EmailActivity" ADD COLUMN "suggestedFormat" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "suggestedIntent" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "format" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "intent" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "productIds" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "reviewedAt" DATETIME;
