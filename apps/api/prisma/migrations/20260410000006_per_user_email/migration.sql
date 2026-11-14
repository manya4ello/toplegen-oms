-- Add userId to email_connections, drop old unique on accountEmail, add new unique on (tenantId, userId)
ALTER TABLE "email_connections"
  ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';

-- Drop the old unique constraint on accountEmail
DROP INDEX IF EXISTS "email_connections_accountEmail_key";

-- Add new unique constraint on (tenantId, userId)
CREATE UNIQUE INDEX "email_connections_tenantId_userId_key" ON "email_connections"("tenantId", "userId");

-- Add index on userId
CREATE INDEX "email_connections_userId_idx" ON "email_connections"("userId");

-- Add userId to smtp_imap_connections, drop old unique on tenantId, add new unique on (tenantId, userId)
ALTER TABLE "smtp_imap_connections"
  ADD COLUMN "userId" TEXT NOT NULL DEFAULT '';

-- Drop the old unique constraint on tenantId
DROP INDEX IF EXISTS "smtp_imap_connections_tenantId_key";

-- Add new unique constraint on (tenantId, userId)
CREATE UNIQUE INDEX "smtp_imap_connections_tenantId_userId_key" ON "smtp_imap_connections"("tenantId", "userId");

-- Add ownerUserId to sales_intake_threads
ALTER TABLE "sales_intake_threads"
  ADD COLUMN "ownerUserId" TEXT;
