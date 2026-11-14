-- Existing registrations retain BUG-183 behavior; only new clients rotate.
ALTER TABLE "mcp_oauth_clients" ADD COLUMN "refreshPolicy" TEXT;
UPDATE "mcp_oauth_clients" SET "refreshPolicy" = 'legacy_stable_v1';
ALTER TABLE "mcp_oauth_clients" ALTER COLUMN "refreshPolicy" SET NOT NULL,
  ALTER COLUMN "refreshPolicy" SET DEFAULT 'rotating_v2',
  ADD CONSTRAINT "mcp_client_refresh_policy" CHECK ("refreshPolicy" IN ('legacy_stable_v1','rotating_v2'));
ALTER TABLE "mcp_oauth_grants" ADD COLUMN "refreshPolicy" TEXT;
UPDATE "mcp_oauth_grants" SET "refreshPolicy" = 'legacy_stable_v1';
ALTER TABLE "mcp_oauth_grants" ALTER COLUMN "refreshPolicy" SET NOT NULL,
  ALTER COLUMN "refreshPolicy" SET DEFAULT 'rotating_v2',
  ADD CONSTRAINT "mcp_grant_refresh_policy" CHECK ("refreshPolicy" IN ('legacy_stable_v1','rotating_v2'));

CREATE TABLE "mcp_oauth_token_history" (
  "tokenHash" TEXT PRIMARY KEY,
  "grantId" UUID NOT NULL REFERENCES "mcp_oauth_grants"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('access','refresh')),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "spentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "mcp_oauth_token_history_grantId_idx" ON "mcp_oauth_token_history"("grantId");

CREATE FUNCTION mcp_refresh_policy_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."refreshPolicy" IS DISTINCT FROM OLD."refreshPolicy" THEN
    RAISE EXCEPTION 'MCP refresh policy is immutable';
  END IF;
  IF TG_TABLE_NAME = 'mcp_oauth_grants' THEN
    IF TG_OP = 'UPDATE' AND (NEW."clientId" IS DISTINCT FROM OLD."clientId" OR
      NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."userId" IS DISTINCT FROM OLD."userId") THEN
      RAISE EXCEPTION 'MCP grant identity is immutable';
    END IF;
    IF NEW."refreshPolicy" IS DISTINCT FROM (SELECT "refreshPolicy" FROM "mcp_oauth_clients" WHERE "clientId" = NEW."clientId") THEN
      RAISE EXCEPTION 'MCP grant policy must match its client';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mcp_client_policy_immutable BEFORE UPDATE ON "mcp_oauth_clients"
  FOR EACH ROW EXECUTE FUNCTION mcp_refresh_policy_immutable();
CREATE TRIGGER mcp_grant_policy_immutable BEFORE INSERT OR UPDATE ON "mcp_oauth_grants"
  FOR EACH ROW EXECUTE FUNCTION mcp_refresh_policy_immutable();
