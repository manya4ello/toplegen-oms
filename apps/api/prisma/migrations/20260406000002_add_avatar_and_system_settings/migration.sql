-- Add avatarUrl to auth_users
ALTER TABLE "auth_users" ADD COLUMN "avatarUrl" TEXT;

-- Create system_settings table
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);
