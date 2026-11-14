-- BUG-205: give the customer's own document number a canonical form, and a
-- place to record a direct-order creation attempt so a retry can replay it.
--
-- Deliberately NO unique index here. Whether one can be created depends on
-- whether production already holds two direct orders sharing a customer and a
-- normalized reference. Migrations run in their own container before the API
-- starts, so an index that its own data violates aborts the release. The check
-- lives in scripts/deployment/check-sales-order-source-duplicates.mjs and the
-- constraint ships in a later migration once that check comes back clean.

ALTER TABLE "sales_orders" ADD COLUMN "sourceReferenceNormalized" TEXT;

-- Backfill with exactly the rule the service applies: trim the ends, collapse
-- internal whitespace, fold case. Separators and prefixes survive.
UPDATE "sales_orders"
SET "sourceReferenceNormalized" =
      lower(regexp_replace(btrim("sourceReference"), '\s+', ' ', 'g'))
WHERE "origin" = 'direct'
  AND "sourceReference" IS NOT NULL
  AND btrim("sourceReference") <> '';

CREATE INDEX "sales_orders_tenantId_companyId_sourceReferenceNormalized_idx"
  ON "sales_orders"("tenantId", "companyId", "sourceReferenceNormalized");

CREATE TABLE "sales_order_direct_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "actorUserId" UUID NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "salesOrderId" UUID,
    "responseJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_order_direct_operations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sales_order_direct_operations_tenantId_actorUserId_operatio_key"
  ON "sales_order_direct_operations"("tenantId", "actorUserId", "operationKeyHash");

CREATE INDEX "sales_order_direct_operations_tenantId_idx"
  ON "sales_order_direct_operations"("tenantId");

CREATE INDEX "sales_order_direct_operations_createdAt_idx"
  ON "sales_order_direct_operations"("createdAt" DESC);
