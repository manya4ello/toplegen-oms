CREATE TABLE "email_extraction_actions" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "reviewId" UUID NOT NULL,
 "actorId" UUID NOT NULL, "actorPrincipalType" VARCHAR(16) NOT NULL,
 "prepareOperationId" UUID NOT NULL, "prepareRequestHash" VARCHAR(64) NOT NULL,
 "kind" VARCHAR(32) NOT NULL, "generation" INTEGER NOT NULL, "reviewRevision" INTEGER NOT NULL,
 "originalSnapshotHash" VARCHAR(64) NOT NULL, "sourceContentHash" VARCHAR(64) NOT NULL,
 "consumptionAnchorsJson" JSONB NOT NULL, "preparedJson" JSONB NOT NULL, "preparedHash" VARCHAR(64) NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "expiresAt" TIMESTAMP(3) NOT NULL,
 "confirmOperationId" UUID, "confirmRequestHash" VARCHAR(64), "committedAt" TIMESTAMP(3), "receiptJson" JSONB,
 CONSTRAINT "email_extraction_actions_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "email_action_identity_check" CHECK ("actorPrincipalType" IN ('human','ai') AND kind IN ('rfq.create','rfq.add') AND generation >= 0 AND "reviewRevision" >= 0),
 CONSTRAINT "email_action_hash_check" CHECK ("prepareRequestHash" ~ '^[a-f0-9]{64}$' AND "preparedHash" ~ '^[a-f0-9]{64}$' AND "originalSnapshotHash" ~ '^[a-f0-9]{64}$' AND "sourceContentHash" ~ '^[a-f0-9]{64}$'),
 CONSTRAINT "email_action_payload_check" CHECK (jsonb_typeof("preparedJson")='object' AND jsonb_typeof("consumptionAnchorsJson")='array' AND jsonb_array_length("consumptionAnchorsJson") BETWEEN 1 AND 40 AND octet_length("preparedJson"::text)<=4194304),
 CONSTRAINT "email_action_ttl_check" CHECK ("expiresAt"="createdAt" + INTERVAL '15 minutes'),
 CONSTRAINT "email_action_receipt_check" CHECK (
  ("confirmOperationId" IS NULL AND "confirmRequestHash" IS NULL AND "committedAt" IS NULL AND "receiptJson" IS NULL) OR
  ("confirmOperationId" IS NOT NULL AND "confirmRequestHash" IS NOT NULL AND "confirmRequestHash" ~ '^[a-f0-9]{64}$' AND "committedAt" IS NOT NULL AND "receiptJson" IS NOT NULL AND jsonb_typeof("receiptJson")='object')
 )
);
CREATE UNIQUE INDEX "email_extraction_actions_tenantId_id_key" ON "email_extraction_actions"("tenantId","id");
CREATE UNIQUE INDEX "email_extraction_actions_tenantId_prepareOperationId_key" ON "email_extraction_actions"("tenantId","prepareOperationId");
CREATE UNIQUE INDEX "email_extraction_actions_tenantId_confirmOperationId_key" ON "email_extraction_actions"("tenantId","confirmOperationId");
CREATE INDEX "email_extraction_actions_tenantId_reviewId_createdAt_idx" ON "email_extraction_actions"("tenantId","reviewId","createdAt");
ALTER TABLE "email_extraction_actions" ADD CONSTRAINT "email_extraction_actions_tenantId_reviewId_fkey" FOREIGN KEY ("tenantId","reviewId") REFERENCES "email_extraction_reviews"("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION email_extraction_action_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE anchor JSONB;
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
 FOR anchor IN SELECT * FROM jsonb_array_elements(NEW."consumptionAnchorsJson") LOOP
  IF anchor->>'reviewId' IS DISTINCT FROM NEW."reviewId"::text OR anchor->>'family' IS DISTINCT FROM 'rfq' OR
   anchor->>'targetScope' IS DISTINCT FROM (CASE WHEN NEW.kind='rfq.create' THEN 'new-document' ELSE 'rfq:' || (NEW."preparedJson"->'target'->>'id') END) OR
   NOT EXISTS (SELECT 1 FROM email_extraction_reviews r, jsonb_array_elements(r."originalSnapshotJson"->'items') i WHERE r."tenantId"=NEW."tenantId" AND r.id=NEW."reviewId" AND i->>'id'=anchor->>'originalItemId') THEN
   RAISE EXCEPTION 'Extraction action original is outside retained review' USING ERRCODE='23503';
  END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER email_extraction_action_guard BEFORE INSERT OR UPDATE ON email_extraction_actions FOR EACH ROW EXECUTE FUNCTION email_extraction_action_guard();
