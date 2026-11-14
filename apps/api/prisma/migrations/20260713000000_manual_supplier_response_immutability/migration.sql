BEGIN;

CREATE OR REPLACE FUNCTION "proc_supplier_parsed_evidence_immutable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  response_status TEXT;
  response_source_kind TEXT;
  response_id UUID;
  response_tenant_id TEXT;
BEGIN
  response_id := COALESCE(NEW."responseId", OLD."responseId");
  response_tenant_id := COALESCE(NEW."tenantId", OLD."tenantId");

  SELECT "parseStatus", "sourceKind"
  INTO response_status, response_source_kind
  FROM "proc_supplier_responses"
  WHERE "tenantId" = response_tenant_id
    AND "id" = response_id
  FOR UPDATE;

  IF response_status = 'parsed' THEN
    RAISE EXCEPTION 'parsed supplier evidence is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF response_source_kind = 'manual_entry' THEN
    IF TG_OP <> 'INSERT' OR EXISTS (
      SELECT 1
      FROM "proc_supplier_response_evidence_artifacts" artifact
      WHERE artifact."tenantId" = response_tenant_id
        AND artifact."responseId" = response_id
    ) THEN
      RAISE EXCEPTION 'attested supplier evidence is immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

COMMIT;
