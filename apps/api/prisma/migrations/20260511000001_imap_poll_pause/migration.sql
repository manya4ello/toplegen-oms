-- BUG-125: stop hammering IMAP servers with bad creds. Track consecutive
-- failures and a pause flag so the poll loop can self-quiesce.

ALTER TABLE "smtp_imap_connections"
  ADD COLUMN "consecutiveImapErrors" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "imapPollPaused"        BOOLEAN NOT NULL DEFAULT false;
