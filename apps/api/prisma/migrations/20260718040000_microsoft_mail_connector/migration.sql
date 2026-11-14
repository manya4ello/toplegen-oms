-- Persist the exact organization mailbox requested before leaving for Microsoft.
-- The callback must bind the verified Graph mailbox to this durable intent rather
-- than accepting a caller-controlled mailbox after authorization.
ALTER TABLE "email_oauth_authorizations"
ADD COLUMN "requestedMailboxAddress" TEXT;
