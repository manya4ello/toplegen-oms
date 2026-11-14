ALTER TABLE "portal_user_tenants" ADD COLUMN "disabledAt" TIMESTAMP(3);
-- Record future membership transitions only; existing unknown dates stay NULL.
CREATE FUNCTION retention_portal_membership_disabled_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IN ('suspended', 'revoked') THEN NEW."disabledAt" := CURRENT_TIMESTAMP; END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status IN ('suspended', 'revoked') THEN
      IF OLD.status NOT IN ('suspended', 'revoked') THEN NEW."disabledAt" := CURRENT_TIMESTAMP; END IF;
    ELSE NEW."disabledAt" := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER retention_portal_membership_disabled_at BEFORE INSERT OR UPDATE OF status ON "portal_user_tenants"
FOR EACH ROW EXECUTE FUNCTION retention_portal_membership_disabled_at();
