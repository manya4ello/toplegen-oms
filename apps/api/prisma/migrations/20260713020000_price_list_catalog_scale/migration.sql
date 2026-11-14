-- Catalog-scale price-list matching needs one composite lookup index and
-- normalized unmatched rows so the review UI never loads a complete catalog.
CREATE INDEX "catalog_supplier_product_links_supplierCompanyId_supplierProductCode_idx"
ON "catalog_supplier_product_links"("supplierCompanyId", "supplierProductCode");

CREATE TABLE "price_list_unmatched_items" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "importId" UUID NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_list_unmatched_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "price_list_unmatched_items_tenantId_importId_rowNumber_id_idx"
ON "price_list_unmatched_items"("tenantId", "importId", "rowNumber", "id");

CREATE INDEX "price_list_unmatched_items_importId_supplierCode_idx"
ON "price_list_unmatched_items"("importId", "supplierCode");

ALTER TABLE "price_list_unmatched_items"
ADD CONSTRAINT "price_list_unmatched_items_importId_fkey"
FOREIGN KEY ("importId") REFERENCES "price_list_imports"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- Normalize legacy JSON rows once during upgrade. Keep the JSON copy for one
-- expand/contract rollback window: the previous API image reads only this
-- column. The new API prefers the paginated table and dual-writes the JSON.
INSERT INTO "price_list_unmatched_items" (
    "id",
    "tenantId",
    "importId",
    "rowNumber",
    "supplierCode",
    "productName",
    "unitPrice",
    "currencyCode",
    "effectiveFrom",
    "effectiveUntil"
)
SELECT
    gen_random_uuid(),
    import_row."tenantId",
    import_row."id",
    COALESCE(NULLIF(item.value->>'rowNumber', '')::integer, item.ordinality::integer),
    item.value->>'supplierCode',
    item.value->>'productName',
    (item.value->>'unitPrice')::decimal(18,6),
    item.value->>'currencyCode',
    NULLIF(item.value->>'effectiveFrom', '')::timestamptz AT TIME ZONE 'UTC',
    NULLIF(item.value->>'effectiveUntil', '')::timestamptz AT TIME ZONE 'UTC'
FROM "price_list_imports" AS import_row
CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(import_row."unmatchedJson") = 'array'
        THEN import_row."unmatchedJson"
      ELSE '[]'::jsonb
    END
)
WITH ORDINALITY AS item(value, ordinality)
WHERE jsonb_typeof(import_row."unmatchedJson") = 'array';
