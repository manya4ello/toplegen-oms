-- U2 extends, rather than rewrites, the accepted U1 RFQ intent contract.
ALTER TABLE email_extraction_actions DROP CONSTRAINT email_action_identity_check;
ALTER TABLE email_extraction_actions ADD CONSTRAINT email_action_identity_check
 CHECK ("actorPrincipalType" IN ('human','ai') AND kind IN ('rfq.create','rfq.add','product.create','company.create') AND generation >= 0 AND "reviewRevision" >= 0);

-- A proposal identity belongs to one retained review. Review edits/withdrawal
-- never release consumption; a new generation must create new explicit IDs.
CREATE UNIQUE INDEX email_action_consumed_proposal_key ON email_extraction_actions
 ("tenantId", "reviewId", (("preparedJson"->'proposal'->>'id')))
 WHERE kind IN ('product.create','company.create') AND "committedAt" IS NOT NULL;

-- Fail closed on incompatible historical identities; never rewrite receipts.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM email_extraction_actions a,
  LATERAL unnest(ARRAY[a."prepareOperationId",a."confirmOperationId"]) AS operations(op)
  WHERE op IS NOT NULL GROUP BY a."tenantId",op HAVING count(*)>1) THEN
  RAISE EXCEPTION 'Extraction action operation namespace contains reused identities' USING ERRCODE='23505';
 END IF;
END $$;

CREATE OR REPLACE FUNCTION email_extraction_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE anchor JSONB; operation_id UUID;
BEGIN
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
 IF NEW.kind IN ('product.create','company.create') AND jsonb_array_length(NEW."consumptionAnchorsJson") <> 1 THEN
  RAISE EXCEPTION 'Canonical action requires one proposal anchor' USING ERRCODE='23514';
 END IF;
 FOR anchor IN SELECT * FROM jsonb_array_elements(NEW."consumptionAnchorsJson") LOOP
  IF NEW.kind IN ('rfq.create','rfq.add') THEN
   -- Preserve U1 RFQ checks byte-for-byte in their original branch.
   IF anchor->>'reviewId' IS DISTINCT FROM NEW."reviewId"::text OR anchor->>'family' IS DISTINCT FROM 'rfq' OR
    anchor->>'targetScope' IS DISTINCT FROM (CASE WHEN NEW.kind='rfq.create' THEN 'new-document' ELSE 'rfq:' || (NEW."preparedJson"->'target'->>'id') END) OR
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
