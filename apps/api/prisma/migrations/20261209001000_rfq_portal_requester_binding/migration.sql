-- The actionable staff requester and the original portal entitlement are distinct.
-- A changed live RFQ stays hidden externally, including if requester is changed back,
-- because lines and attachments can have changed in the intervening period.
ALTER TABLE sales_rfqs ADD COLUMN "portalRequesterBindingJson" JSONB;

CREATE FUNCTION preserve_rfq_portal_requester() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."portalRequesterBindingJson" IS NOT NULL THEN
    IF NEW."portalRequesterBindingJson" IS DISTINCT FROM OLD."portalRequesterBindingJson" THEN
      RAISE EXCEPTION 'RFQ original portal requester evidence is immutable' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."requesterCompanyId" IS DISTINCT FROM OLD."requesterCompanyId" THEN
    NEW."portalRequesterBindingJson" := jsonb_build_object('companyId', OLD."requesterCompanyId");
  ELSIF NEW."portalRequesterBindingJson" IS NOT NULL THEN
    RAISE EXCEPTION 'RFQ original portal requester evidence can only record a requester change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER rfq_original_portal_requester_guard
BEFORE UPDATE OF "requesterCompanyId", "portalRequesterBindingJson" ON sales_rfqs
FOR EACH ROW EXECUTE FUNCTION preserve_rfq_portal_requester();
