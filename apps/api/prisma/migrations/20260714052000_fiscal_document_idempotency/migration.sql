-- U18: reserve external fiscal-document creation before calling the provider.
-- Unknown provider outcomes are retained as a hard no-resend gate.

CREATE TABLE "fiscal_document_operations" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL,
  "salesOrderId" UUID NOT NULL,
  "docType" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "actorUserId" UUID NOT NULL,
  "operationKeyHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "leaseUntil" TIMESTAMP(3),
  "providerExternalId" TEXT,
  "fiscalDocumentId" UUID,
  "failureCode" TEXT,
  "failureDetail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fiscal_document_operations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "fiscal_document_operation_order_doc_key"
  ON "fiscal_document_operations"("tenantId", "salesOrderId", "docType");
CREATE UNIQUE INDEX "fiscal_document_operation_actor_key"
  ON "fiscal_document_operations"("tenantId", "actorUserId", "operationKeyHash");
CREATE UNIQUE INDEX "fiscal_document_operation_document_key"
  ON "fiscal_document_operations"("fiscalDocumentId");
CREATE INDEX "fiscal_document_operation_status_idx"
  ON "fiscal_document_operations"("tenantId", "status", "updatedAt");

ALTER TABLE "fiscal_document_operations"
  ADD CONSTRAINT "fiscal_document_operations_order_fkey"
  FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "fiscal_document_operations_document_fkey"
  FOREIGN KEY ("fiscalDocumentId") REFERENCES "fiscal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
