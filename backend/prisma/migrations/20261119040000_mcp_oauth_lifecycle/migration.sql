ALTER TABLE "OAuthCode" ADD COLUMN "denialHash" TEXT;
ALTER TABLE "OAuthGrant" ADD COLUMN "redirectHost" TEXT;
