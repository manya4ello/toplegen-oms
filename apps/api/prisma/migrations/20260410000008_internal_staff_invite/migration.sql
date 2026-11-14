ALTER TABLE "internal_staff" ADD COLUMN IF NOT EXISTS "email" TEXT;
ALTER TABLE "internal_staff" ADD COLUMN IF NOT EXISTS "invite_token" TEXT;
ALTER TABLE "internal_staff" ADD COLUMN IF NOT EXISTS "invite_expires_at" TIMESTAMPTZ;
ALTER TABLE "internal_staff" ALTER COLUMN "password_hash" DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "internal_staff_email_key" ON "internal_staff"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "internal_staff_invite_token_key" ON "internal_staff"("invite_token");
