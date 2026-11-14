-- FEAT-066 U6: additive kind/anchor support. Existing intents and receipts
-- are not rewritten; the latest BUG-160 retirement exception is preserved.
ALTER TABLE email_extraction_actions DROP CONSTRAINT email_action_identity_check;
ALTER TABLE email_extraction_actions ADD CONSTRAINT email_action_identity_check
 CHECK ("actorPrincipalType" IN ('human','ai') AND kind IN ('rfq.create','rfq.add','product.create','company.create','quotation.create','quotation.add','sales_order.create','sales_order.add','supplier_price.update') AND generation >= 0 AND "reviewRevision" >= 0);

CREATE OR REPLACE FUNCTION email_extraction_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE anchor JSONB; operation_id UUID;
BEGIN
 -- The only permitted intent change retires an already expired, unapplied
 -- private payload. IDs, ancestry anchors, namespaces, hashes and receipts stay
 -- byte-for-byte unchanged; no client timestamp can make an active intent old.
 IF TG_OP='UPDATE' AND OLD."committedAt" IS NULL AND OLD."confirmOperationId" IS NULL
  AND OLD."confirmRequestHash" IS NULL AND OLD."receiptJson" IS NULL
  AND OLD."expiresAt" <= CURRENT_TIMESTAMP - INTERVAL '24 hours'
  AND NEW."preparedJson" = '{"retention":"retention-minimized/v1"}'::jsonb
  AND OLD."preparedJson" IS DISTINCT FROM NEW."preparedJson"
  AND (to_jsonb(NEW) - 'preparedJson') = (to_jsonb(OLD) - 'preparedJson') THEN
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND ROW(NEW.id,NEW."tenantId",NEW."reviewId",NEW."actorId",NEW."actorPrincipalType",NEW."prepareOperationId",NEW."prepareRequestHash",NEW.kind,NEW.generation,NEW."reviewRevision",NEW."originalSnapshotHash",NEW."sourceContentHash",NEW."consumptionAnchorsJson",NEW."preparedJson",NEW."preparedHash",NEW."createdAt",NEW."expiresAt")
 IS DISTINCT FROM ROW(OLD.id,OLD."tenantId",OLD."reviewId",OLD."actorId",OLD."actorPrincipalType",OLD."prepareOperationId",OLD."prepareRequestHash",OLD.kind,OLD.generation,OLD."reviewRevision",OLD."originalSnapshotHash",OLD."sourceContentHash",OLD."consumptionAnchorsJson",OLD."preparedJson",OLD."preparedHash",OLD."createdAt",OLD."expiresAt") THEN
  RAISE EXCEPTION 'Extraction action intent is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND OLD."committedAt" IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Extraction action receipt is immutable' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM email_extraction_reviews r WHERE r."tenantId"=NEW."tenantId" AND r.id=NEW."reviewId" AND r.generation=NEW.generation AND r."originalSnapshotHash"=NEW."originalSnapshotHash" AND r."sourceContentHash"=NEW."sourceContentHash") THEN
  RAISE EXCEPTION 'Extraction action requires exact retained review ancestry' USING ERRCODE='23503';
 END IF;
 IF NEW.kind IN ('product.create','company.create','supplier_price.update') AND jsonb_array_length(NEW."consumptionAnchorsJson") <> 1 THEN
  RAISE EXCEPTION 'Canonical action requires one proposal anchor' USING ERRCODE='23514';
 END IF;
 FOR anchor IN SELECT * FROM jsonb_array_elements(NEW."consumptionAnchorsJson") LOOP
  IF NEW.kind IN ('rfq.create','rfq.add','quotation.create','quotation.add','sales_order.create','sales_order.add','supplier_price.update') THEN
   -- Native document families retain exact original/review ancestry.
   IF anchor->>'reviewId' IS DISTINCT FROM NEW."reviewId"::text OR anchor->>'family' IS DISTINCT FROM split_part(NEW.kind,'.',1) OR
    anchor->>'targetScope' IS DISTINCT FROM (CASE WHEN NEW.kind IN ('rfq.create','quotation.create','sales_order.create') THEN 'new-document' ELSE split_part(NEW.kind,'.',1) || ':' || (NEW."preparedJson"->'target'->>'id') END) OR
    NOT EXISTS (SELECT 1 FROM email_extraction_reviews r, jsonb_array_elements(r."originalSnapshotJson"->'items') i WHERE r."tenantId"=NEW."tenantId" AND r.id=NEW."reviewId" AND i->>'id'=anchor->>'originalItemId') THEN
    RAISE EXCEPTION 'Extraction action original is outside retained review' USING ERRCODE='23503';
   END IF;
  ELSE
   IF NEW."preparedJson"->>'kind' IS DISTINCT FROM NEW.kind OR
    anchor->>'reviewId' IS DISTINCT FROM NEW."reviewId"::text OR
    anchor->>'family' IS DISTINCT FROM split_part(NEW.kind,'.',1) OR
    anchor->>'targetScope' IS DISTINCT FROM 'new-canon' OR
    anchor->>'proposalId' IS DISTINCT FROM NEW."preparedJson"->'proposal'->>'id' OR
    NOT EXISTS (SELECT 1 FROM email_extraction_entity_proposals p
      WHERE p."tenantId"=NEW."tenantId" AND p."reviewId"=NEW."reviewId"
       AND p.id::text=anchor->>'proposalId' AND p.kind=split_part(NEW.kind,'.',1)
       AND p."originalItemId"::text IS NOT DISTINCT FROM NEW."preparedJson"->'proposal'->>'originalItemId'
       AND (NEW.kind='company.create' AND p."originalItemId" IS NULL OR
        NEW.kind='product.create' AND EXISTS (SELECT 1 FROM email_extraction_reviews r,
          jsonb_array_elements(r."originalSnapshotJson"->'items') i WHERE r."tenantId"=NEW."tenantId"
          AND r.id=NEW."reviewId" AND i->>'id'=p."originalItemId"::text))) THEN
    RAISE EXCEPTION 'Canonical proposal is outside exact retained review ancestry' USING ERRCODE='23503';
   END IF;
  END IF;
 END LOOP;
 -- One tenant namespace across both phases. Pair locks use the application's
 -- sorted UUID order; a waiting trigger rechecks ownership after the winner.
 FOR operation_id IN SELECT DISTINCT op FROM unnest(ARRAY[NEW."prepareOperationId",NEW."confirmOperationId"]) AS operations(op)
  WHERE op IS NOT NULL ORDER BY op LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('email-extraction-action-operation:' || NEW."tenantId" || ':' || operation_id::text,0));
 END LOOP;
 IF NEW."confirmOperationId"=NEW."prepareOperationId" OR EXISTS (
  SELECT 1 FROM email_extraction_actions a WHERE a."tenantId"=NEW."tenantId" AND a.id<>NEW.id AND
   (a."prepareOperationId"=NEW."prepareOperationId" OR a."confirmOperationId"=NEW."prepareOperationId" OR
    a."prepareOperationId"=NEW."confirmOperationId" OR a."confirmOperationId"=NEW."confirmOperationId")
 ) THEN
  RAISE EXCEPTION 'Extraction action operation belongs to another phase or action'
   USING ERRCODE='23505', CONSTRAINT='email_action_operation_namespace_key';
 END IF;
 RETURN NEW;
END $$;

