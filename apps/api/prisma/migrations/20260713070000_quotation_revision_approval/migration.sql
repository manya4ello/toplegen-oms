ALTER TABLE "sales_quotations"
ADD COLUMN "approvalContextJson" JSONB;

CREATE TABLE "sales_quotation_approval_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "quotationId" UUID NOT NULL,
    "revisionId" TEXT NOT NULL,
    "revisionNo" INTEGER NOT NULL,
    "revisionSnapshotHash" TEXT NOT NULL,
    "actorUserId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" JSONB NOT NULL,
    "auditEventId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_quotation_approval_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sales_quotation_approval_operations_action_check"
      CHECK ("action" IN ('request', 'approve', 'reject')),
    CONSTRAINT "sales_quotation_approval_operations_revisionNo_check"
      CHECK ("revisionNo" > 0),
    CONSTRAINT "sales_quotation_approval_operations_revisionId_check"
      CHECK (length(btrim("revisionId")) > 0),
    CONSTRAINT "sales_quotation_approval_operations_revisionSnapshotHash_check"
      CHECK ("revisionSnapshotHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "sales_quotation_approval_operations_operationKeyHash_check"
      CHECK ("operationKeyHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "sales_quotation_approval_operations_requestHash_check"
      CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "sales_quotation_approval_operations_responseJson_check"
      CHECK (jsonb_typeof("responseJson") = 'object')
);

CREATE UNIQUE INDEX "sales_quotations_tenantId_id_key"
ON "sales_quotations"("tenantId", "id");

CREATE UNIQUE INDEX "sales_quotation_approval_operations_auditEventId_key"
ON "sales_quotation_approval_operations"("auditEventId");

CREATE UNIQUE INDEX "sales_quotation_approval_operations_tenantId_actorUserId_operationKeyHash_key"
ON "sales_quotation_approval_operations"("tenantId", "actorUserId", "operationKeyHash");

CREATE INDEX "sales_quotation_approval_operations_tenantId_quotationId_revisionNo_idx"
ON "sales_quotation_approval_operations"("tenantId", "quotationId", "revisionNo");

CREATE INDEX "sales_quotation_approval_operations_tenantId_quotationId_createdAt_idx"
ON "sales_quotation_approval_operations"("tenantId", "quotationId", "createdAt" DESC);

ALTER TABLE "sales_quotation_approval_operations"
ADD CONSTRAINT "sales_quotation_approval_operations_tenantId_quotationId_fkey"
FOREIGN KEY ("tenantId", "quotationId") REFERENCES "sales_quotations"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
