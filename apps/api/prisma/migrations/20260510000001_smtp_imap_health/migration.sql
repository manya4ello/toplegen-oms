-- BUG-120: persist live IMAP-pull outcomes on smtp_imap_connections so the
-- UI can show real health (smtp-only / failing / ok) instead of a static
-- "Connected" badge based on the isActive flag.

ALTER TABLE "smtp_imap_connections"
  ADD COLUMN "lastImapOkAt"    TIMESTAMP(3),
  ADD COLUMN "lastImapErrorAt" TIMESTAMP(3),
  ADD COLUMN "lastImapError"   TEXT;
