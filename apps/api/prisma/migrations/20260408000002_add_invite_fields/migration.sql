-- Add invite token fields to auth_users
ALTER TABLE "auth_users" ADD COLUMN "inviteToken" TEXT;
ALTER TABLE "auth_users" ADD COLUMN "inviteExpiresAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "auth_users_inviteToken_key" ON "auth_users"("inviteToken");
