-- Reserve one customer-PO source upload per tenant and canonical PO identity
-- across actors. Generic attachment operations leave this nullable and keep
-- their existing actor-scoped idempotency key.
ALTER TABLE "attachments"
  ADD COLUMN "sharedOperationKeyHash" TEXT;

CREATE UNIQUE INDEX "attachments_tenant_shared_operation_key"
  ON "attachments"("tenantId", "sharedOperationKeyHash");
