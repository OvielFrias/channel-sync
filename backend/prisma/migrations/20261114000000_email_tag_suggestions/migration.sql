-- Who suggested an email's tags (rules or claude), the products Claude suggested, and who wrote the tags last and through what.
-- AlterTable
ALTER TABLE "EmailActivity" ADD COLUMN "suggestedBy" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "suggestedProductIds" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "taggedByUserId" TEXT;
ALTER TABLE "EmailActivity" ADD COLUMN "taggedVia" TEXT;

-- Every suggestion stored so far is the nightly rule guess.
UPDATE "EmailActivity" SET "suggestedBy" = 'rules' WHERE "suggestedFormat" IS NOT NULL OR "suggestedIntent" IS NOT NULL;
