CREATE TYPE "EmailOAuthCapability" AS ENUM ('SEND_ONLY', 'READ_SEND');

ALTER TABLE "email_oauth_authorizations"
  ADD COLUMN "requestedCapability" "EmailOAuthCapability" NOT NULL DEFAULT 'READ_SEND';

ALTER TABLE "email_connectors"
  ADD COLUMN "oauthCapability" "EmailOAuthCapability";
