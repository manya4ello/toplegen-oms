-- Additive only. Existing completed/processing/failed jobs are not backfilled.
CREATE TABLE "email_extraction_reviews" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "jobId" UUID NOT NULL,
 "generation" INTEGER NOT NULL, "sourceSchemaVersion" INTEGER,
 "sourceContentHash" VARCHAR(64) NOT NULL, "originalSchemaVersion" INTEGER NOT NULL DEFAULT 1,
 "originalSnapshotHash" VARCHAR(64) NOT NULL, "originalSnapshotJson" JSONB NOT NULL,
 "currentStateJson" JSONB NOT NULL, "revision" INTEGER NOT NULL DEFAULT 0,
 "completedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "email_extraction_reviews_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "email_review_versions_check" CHECK ("generation">=0 AND "revision">=0 AND "originalSchemaVersion"=1 AND ("sourceSchemaVersion" IS NULL OR "sourceSchemaVersion">=0)),
 CONSTRAINT "email_review_hash_check" CHECK ("sourceContentHash" ~ '^[a-f0-9]{64}$' AND "originalSnapshotHash" ~ '^[a-f0-9]{64}$'),
 CONSTRAINT "email_review_json_check" CHECK (jsonb_typeof("originalSnapshotJson")='object' AND jsonb_typeof("currentStateJson")='object' AND octet_length("originalSnapshotJson"::text)<=4194304)
);
CREATE UNIQUE INDEX "email_extraction_reviews_tenantId_id_key" ON "email_extraction_reviews"("tenantId","id");
CREATE UNIQUE INDEX "email_extraction_reviews_tenantId_jobId_generation_key" ON "email_extraction_reviews"("tenantId","jobId","generation");
CREATE INDEX "email_extraction_reviews_tenantId_jobId_completedAt_idx" ON "email_extraction_reviews"("tenantId","jobId","completedAt");
ALTER TABLE "email_extraction_reviews" ADD CONSTRAINT "email_extraction_reviews_tenantId_jobId_fkey" FOREIGN KEY ("tenantId","jobId") REFERENCES "email_extraction_jobs"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "email_extraction_entity_proposals" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "reviewId" UUID NOT NULL,
 "kind" VARCHAR(16) NOT NULL, "originalItemId" UUID, "payloadJson" JSONB NOT NULL,
 "revision" INTEGER NOT NULL DEFAULT 1, "status" VARCHAR(16) NOT NULL DEFAULT 'proposed',
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "email_extraction_entity_proposals_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "email_proposal_kind_check" CHECK (("kind"='product' AND "originalItemId" IS NOT NULL) OR ("kind"='company' AND "originalItemId" IS NULL)),
 CONSTRAINT "email_proposal_state_check" CHECK ("revision">0 AND "status" IN ('proposed','withdrawn')),
 CONSTRAINT "email_proposal_payload_check" CHECK (jsonb_typeof("payloadJson")='object' AND octet_length("payloadJson"::text)<=16384)
);
CREATE UNIQUE INDEX "email_extraction_entity_proposals_tenantId_id_key" ON "email_extraction_entity_proposals"("tenantId","id");
CREATE UNIQUE INDEX "email_extraction_entity_proposals_tenantId_reviewId_id_key" ON "email_extraction_entity_proposals"("tenantId","reviewId","id");
CREATE INDEX "email_extraction_entity_proposals_tenantId_reviewId_status_idx" ON "email_extraction_entity_proposals"("tenantId","reviewId","status");
CREATE UNIQUE INDEX "email_proposal_active_product_key" ON "email_extraction_entity_proposals"("tenantId","reviewId","originalItemId") WHERE "kind"='product' AND "status"='proposed';
CREATE UNIQUE INDEX "email_proposal_active_company_key" ON "email_extraction_entity_proposals"("tenantId","reviewId") WHERE "kind"='company' AND "status"='proposed';
ALTER TABLE "email_extraction_entity_proposals" ADD CONSTRAINT "email_extraction_entity_proposals_tenantId_reviewId_fkey" FOREIGN KEY ("tenantId","reviewId") REFERENCES "email_extraction_reviews"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "email_extraction_review_revisions" (
 "id" UUID NOT NULL, "tenantId" TEXT NOT NULL, "reviewId" UUID NOT NULL,
 "revision" INTEGER NOT NULL, "operationId" UUID NOT NULL, "requestHash" VARCHAR(64) NOT NULL,
 "actorId" UUID NOT NULL, "actorPrincipalType" VARCHAR(16) NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "targetType" VARCHAR(16) NOT NULL, "targetItemId" UUID, "targetProposalId" UUID,
 "beforeJson" JSONB NOT NULL, "afterJson" JSONB NOT NULL, "changedCategoriesJson" JSONB NOT NULL,
 CONSTRAINT "email_extraction_review_revisions_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "email_review_revision_check" CHECK ("revision">0 AND "requestHash" ~ '^[a-f0-9]{64}$' AND "actorPrincipalType" IN ('human','ai')),
 CONSTRAINT "email_review_target_check" CHECK (("targetType"='item' AND "targetItemId" IS NOT NULL AND "targetProposalId" IS NULL) OR ("targetType"='counterparty' AND "targetItemId" IS NULL AND "targetProposalId" IS NULL) OR ("targetType"='proposal' AND "targetItemId" IS NULL AND "targetProposalId" IS NOT NULL)),
 CONSTRAINT "email_review_revision_payload_check" CHECK (octet_length("beforeJson"::text)<=32768 AND octet_length("afterJson"::text)<=32768 AND jsonb_typeof("changedCategoriesJson")='array' AND jsonb_array_length("changedCategoriesJson")<=6 AND "changedCategoriesJson" <@ '["fact_fields","product_override","counterparty","product_proposal","company_proposal","disposition"]'::jsonb)
);
CREATE UNIQUE INDEX "email_extraction_review_revisions_tenantId_id_key" ON "email_extraction_review_revisions"("tenantId","id");
CREATE UNIQUE INDEX "email_extraction_review_revisions_tenantId_operationId_key" ON "email_extraction_review_revisions"("tenantId","operationId");
CREATE UNIQUE INDEX "email_extraction_review_revisions_tenantId_reviewId_revisio_key" ON "email_extraction_review_revisions"("tenantId","reviewId","revision");
ALTER TABLE "email_extraction_review_revisions" ADD CONSTRAINT "email_extraction_review_revisions_tenantId_reviewId_fkey" FOREIGN KEY ("tenantId","reviewId") REFERENCES "email_extraction_reviews"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "email_extraction_review_revisions" ADD CONSTRAINT "email_review_revision_proposal_fkey" FOREIGN KEY ("tenantId","reviewId","targetProposalId") REFERENCES "email_extraction_entity_proposals"("tenantId","reviewId","id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION email_review_immutable_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW."id",NEW."tenantId",NEW."jobId",NEW."generation",NEW."sourceSchemaVersion",NEW."sourceContentHash",NEW."originalSchemaVersion",NEW."originalSnapshotHash",NEW."originalSnapshotJson",NEW."completedAt",NEW."createdAt")
 IS DISTINCT FROM ROW(OLD."id",OLD."tenantId",OLD."jobId",OLD."generation",OLD."sourceSchemaVersion",OLD."sourceContentHash",OLD."originalSchemaVersion",OLD."originalSnapshotHash",OLD."originalSnapshotJson",OLD."completedAt",OLD."createdAt") THEN
  RAISE EXCEPTION 'Extraction review original is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER email_review_immutable_original BEFORE UPDATE ON "email_extraction_reviews" FOR EACH ROW EXECUTE FUNCTION email_review_immutable_original();

CREATE FUNCTION email_review_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Extraction review revision is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER email_review_revision_immutable BEFORE UPDATE ON "email_extraction_review_revisions" FOR EACH ROW EXECUTE FUNCTION email_review_revision_immutable();

-- Membership is checked against retained originals, never the replaceable current table.
CREATE FUNCTION email_review_original_item_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item_id UUID;
BEGIN
 IF TG_TABLE_NAME='email_extraction_entity_proposals' THEN item_id:=NEW."originalItemId"; ELSE item_id:=NEW."targetItemId"; END IF;
 IF item_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM "email_extraction_reviews" r, jsonb_array_elements(r."originalSnapshotJson"->'items') i
  WHERE r."tenantId"=NEW."tenantId" AND r.id=NEW."reviewId" AND i->>'id'=item_id::text
 ) THEN RAISE EXCEPTION 'Original item is outside this review' USING ERRCODE='23503'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER email_proposal_original_item_member BEFORE INSERT OR UPDATE ON "email_extraction_entity_proposals" FOR EACH ROW EXECUTE FUNCTION email_review_original_item_member();
CREATE TRIGGER email_revision_original_item_member BEFORE INSERT ON "email_extraction_review_revisions" FOR EACH ROW EXECUTE FUNCTION email_review_original_item_member();
