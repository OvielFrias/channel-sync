-- AlterTable
ALTER TABLE "EmailActivity" ADD COLUMN "contentHtml" TEXT;

-- Read every email again on the next sync, so emails read before this column existed get their content.
UPDATE "EmailActivity" SET "contentCheckedAt" = NULL;
