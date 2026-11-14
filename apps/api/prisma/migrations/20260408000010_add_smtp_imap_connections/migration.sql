CREATE TABLE IF NOT EXISTS "smtp_imap_connections" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "smtpHost" TEXT NOT NULL,
  "smtpPort" INTEGER NOT NULL DEFAULT 587,
  "smtpUser" TEXT NOT NULL,
  "smtpPass" TEXT NOT NULL,
  "imapHost" TEXT NOT NULL,
  "imapPort" INTEGER NOT NULL DEFAULT 993,
  "imapUser" TEXT NOT NULL,
  "imapPass" TEXT NOT NULL,
  "imapSsl" BOOLEAN NOT NULL DEFAULT true,
  "fromName" TEXT NOT NULL DEFAULT '',
  "fromEmail" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "smtp_imap_connections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "smtp_imap_connections_tenantId_key" ON "smtp_imap_connections"("tenantId");
