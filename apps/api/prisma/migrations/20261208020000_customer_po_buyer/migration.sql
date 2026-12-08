ALTER TABLE "sales_orders" ADD COLUMN "poBuyerName" TEXT, ADD COLUMN "poBuyerTaxId" TEXT,
  ADD COLUMN "poBuyerKey" VARCHAR(64), ADD COLUMN "poBuyerResolution" JSONB;
CREATE UNIQUE INDEX "sales_order_po_buyer_source_key"
  ON "sales_orders"("tenantId", "poBuyerKey", "sourceReferenceNormalized");
ALTER TABLE "sales_orders" ADD COLUMN "poBuyerEvidenceId" UUID,
  ADD CONSTRAINT "sales_order_buyer_evidence_fk" FOREIGN KEY ("tenantId","poBuyerEvidenceId")
    REFERENCES "attachments"("tenantId","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "sales_order_unmatched_draft" CHECK ("poBuyerKey" IS NULL OR "companyId" IS NOT NULL OR "status" IN ('draft','cancelled'));
CREATE INDEX "sales_order_buyer_evidence_idx" ON "sales_orders"("tenantId", "poBuyerEvidenceId");
