-- Binds each MCP consent request to the browser that started it, and its approval to a one-time completion URL.
-- AlterTable
ALTER TABLE "OAuthCode" ADD COLUMN "browserHash" TEXT;
ALTER TABLE "OAuthCode" ADD COLUMN "approvalHash" TEXT;
