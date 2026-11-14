BEGIN;
-- Identity normalization is DB-authoritative; stored legacy values are not rewritten.
-- ECMAScript whitespace is explicit. Dotted I and final sigma are folded before/after
-- lower so existing JS-lowercased legacy spellings remain equivalent to their input.
CREATE FUNCTION auth_identity_normalize(value TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT replace(lower(replace(btrim(value,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), U&'\0130', U&'i\0307')), U&'\03C2', U&'\03C3');
$$;

-- Fail before adding any state. Never disclose conflicting email/login values.
DO $$ DECLARE conflicts BIGINT; BEGIN
  SELECT count(*) INTO conflicts FROM (
    SELECT "tenantId", auth_identity_normalize(identifier)
    FROM "auth_users" u CROSS JOIN LATERAL (VALUES (u.login), (u.email)) v(identifier)
    WHERE identifier IS NOT NULL AND auth_identity_normalize(identifier) <> ''
    GROUP BY "tenantId", auth_identity_normalize(identifier)
    HAVING count(DISTINCT id) > 1
  ) c;
  IF conflicts > 0 THEN RAISE EXCEPTION 'AUTH_IDENTITY_BACKFILL_CONFLICT groups=%', conflicts; END IF;
END $$;

ALTER TABLE "auth_users"
  ADD COLUMN "identityVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pendingEmail" TEXT,
  ADD COLUMN "pendingEmailTokenHash" TEXT,
  ADD COLUMN "pendingEmailExpiresAt" TIMESTAMP(3),
  ADD COLUMN "pendingEmailRequestId" UUID,
  ADD CONSTRAINT "auth_pending_email_complete" CHECK (
    ("pendingEmail" IS NULL AND "pendingEmailTokenHash" IS NULL AND "pendingEmailExpiresAt" IS NULL AND "pendingEmailRequestId" IS NULL)
    OR ("pendingEmail" IS NOT NULL AND auth_identity_normalize("pendingEmail") <> ''
      AND "pendingEmailTokenHash" IS NOT NULL AND "pendingEmailTokenHash" ~ '^[a-f0-9]{64}$' AND "pendingEmailExpiresAt" IS NOT NULL AND "pendingEmailRequestId" IS NOT NULL
      AND "isActive" AND "principalType" = 'human'));
CREATE UNIQUE INDEX "auth_users_pendingEmailTokenHash_key" ON "auth_users"("pendingEmailTokenHash");

CREATE TABLE "auth_user_identifiers" (
  "tenantId" TEXT NOT NULL,
  "normalizedIdentifier" TEXT NOT NULL,
  "userId" UUID NOT NULL,
  CONSTRAINT "auth_user_identifiers_pkey" PRIMARY KEY ("tenantId", "normalizedIdentifier"),
  CONSTRAINT "auth_user_identifiers_tenantId_userId_fkey" FOREIGN KEY ("tenantId", "userId") REFERENCES "auth_users"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "auth_user_identifiers_tenantId_userId_idx" ON "auth_user_identifiers"("tenantId", "userId");
INSERT INTO "auth_user_identifiers" ("tenantId", "normalizedIdentifier", "userId")
SELECT DISTINCT "tenantId", auth_identity_normalize(identifier), id
FROM "auth_users" u CROSS JOIN LATERAL (VALUES (u.login), (u.email)) v(identifier)
WHERE identifier IS NOT NULL AND auth_identity_normalize(identifier) <> '';

CREATE TABLE "auth_identity_operations" (
  id UUID PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "targetUserId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  kind TEXT NOT NULL,
  "keyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  status TEXT NOT NULL,
  "resultVersion" INTEGER,
  "deliveryStatus" TEXT NOT NULL DEFAULT 'not_started',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "auth_identity_operations_tenantId_targetUserId_fkey" FOREIGN KEY ("tenantId", "targetUserId") REFERENCES "auth_users"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "auth_identity_operations_scope_key" ON "auth_identity_operations"("tenantId", "actorUserId", "targetUserId", kind, "keyHash");
CREATE INDEX "auth_identity_operations_tenantId_targetUserId_idx" ON "auth_identity_operations"("tenantId", "targetUserId");

CREATE FUNCTION auth_identity_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW."isActive" OR NEW."principalType" <> 'human' THEN
    NEW."pendingEmail" := NULL; NEW."pendingEmailTokenHash" := NULL;
    NEW."pendingEmailExpiresAt" := NULL; NEW."pendingEmailRequestId" := NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.login, NEW.email, NEW."pendingEmail", NEW."pendingEmailTokenHash", NEW."pendingEmailExpiresAt", NEW."pendingEmailRequestId")
       IS DISTINCT FROM ROW(OLD.login, OLD.email, OLD."pendingEmail", OLD."pendingEmailTokenHash", OLD."pendingEmailExpiresAt", OLD."pendingEmailRequestId") THEN
      NEW."identityVersion" := OLD."identityVersion" + 1;
    ELSE NEW."identityVersion" := OLD."identityVersion";
    END IF;
  ELSE NEW."identityVersion" := 0;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER auth_identity_before_write BEFORE INSERT OR UPDATE ON "auth_users"
FOR EACH ROW EXECUTE FUNCTION auth_identity_before_write();

CREATE FUNCTION auth_identity_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE value TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW."tenantId", NEW.login, NEW.email, NEW."pendingEmail")
    IS NOT DISTINCT FROM ROW(OLD."tenantId", OLD.login, OLD.email, OLD."pendingEmail") THEN RETURN NEW; END IF;
  DELETE FROM "auth_user_identifiers" WHERE "tenantId" = NEW."tenantId" AND "userId" = NEW.id
    AND "normalizedIdentifier" NOT IN (
      SELECT DISTINCT auth_identity_normalize(v) FROM unnest(ARRAY[NEW.login, NEW.email, NEW."pendingEmail"]) v
      WHERE v IS NOT NULL AND auth_identity_normalize(v) <> '');
  FOR value IN SELECT DISTINCT auth_identity_normalize(v) FROM unnest(ARRAY[NEW.login, NEW.email, NEW."pendingEmail"]) v
    WHERE v IS NOT NULL AND auth_identity_normalize(v) <> '' ORDER BY 1 LOOP
    INSERT INTO "auth_user_identifiers" ("tenantId", "normalizedIdentifier", "userId") VALUES (NEW."tenantId", value, NEW.id)
    ON CONFLICT ("tenantId", "normalizedIdentifier") DO UPDATE SET "userId" = "auth_user_identifiers"."userId"
    WHERE "auth_user_identifiers"."userId" = EXCLUDED."userId";
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'AUTH_IDENTIFIER_CONFLICT', CONSTRAINT = 'auth_user_identifiers_pkey'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER auth_identity_sync AFTER INSERT OR UPDATE ON "auth_users"
FOR EACH ROW EXECUTE FUNCTION auth_identity_sync();

-- Application/native SQL cannot remove a reservation to bypass the AuthUser invariant.
CREATE FUNCTION auth_identity_reservation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'AUTH_IDENTIFIER_TRIGGER_OWNED'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER auth_identity_reservation_guard BEFORE INSERT OR UPDATE OR DELETE ON "auth_user_identifiers"
FOR EACH ROW EXECUTE FUNCTION auth_identity_reservation_guard();
CREATE TRIGGER auth_identity_reservation_truncate_guard BEFORE TRUNCATE ON "auth_user_identifiers"
FOR EACH STATEMENT EXECUTE FUNCTION auth_identity_reservation_guard();
COMMIT;
