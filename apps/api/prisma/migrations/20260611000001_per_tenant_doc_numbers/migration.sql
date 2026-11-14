-- BUG-133: document numbers were globally @unique but are generated per-tenant
-- from each tenant's local max, so a new tenant's first document (e.g.
-- QT-2026-0001) collided with an existing tenant's number and the insert was
-- lost. Replace each global single-column unique index with a composite
-- ([tenantId, <no>]) so the same sequence can exist once per tenant.
-- (These ..._key objects are plain unique indexes created by Prisma @unique,
-- verified against pg_constraint/pg_index on production — DROP INDEX is correct.)

DROP INDEX "sales_rfqs_rfqNo_key";
CREATE UNIQUE INDEX "sales_rfqs_tenantId_rfqNo_key" ON "sales_rfqs"("tenantId", "rfqNo");

DROP INDEX "sales_quotations_quotationNo_key";
CREATE UNIQUE INDEX "sales_quotations_tenantId_quotationNo_key" ON "sales_quotations"("tenantId", "quotationNo");

DROP INDEX "sales_orders_orderNo_key";
CREATE UNIQUE INDEX "sales_orders_tenantId_orderNo_key" ON "sales_orders"("tenantId", "orderNo");

DROP INDEX "proc_supplier_inquiries_inquiryNo_key";
CREATE UNIQUE INDEX "proc_supplier_inquiries_tenantId_inquiryNo_key" ON "proc_supplier_inquiries"("tenantId", "inquiryNo");

DROP INDEX "proc_supplier_offers_offerNo_key";
CREATE UNIQUE INDEX "proc_supplier_offers_tenantId_offerNo_key" ON "proc_supplier_offers"("tenantId", "offerNo");

DROP INDEX "proc_purchase_orders_poNo_key";
CREATE UNIQUE INDEX "proc_purchase_orders_tenantId_poNo_key" ON "proc_purchase_orders"("tenantId", "poNo");

DROP INDEX "log_shipments_shipmentNo_key";
CREATE UNIQUE INDEX "log_shipments_tenantId_shipmentNo_key" ON "log_shipments"("tenantId", "shipmentNo");

-- BUG-137 (direct sales orders): a directly-created sales order has no linked
-- quotation, but linkedQuotationId was NOT NULL @db.Uuid. createDirect set it
-- to '' which is an invalid uuid, so every direct-order insert failed silently
-- (the error was swallowed by fire-and-forget persist). Make it nullable so
-- direct orders persist; the service now writes NULL instead of ''.
ALTER TABLE "sales_orders" ALTER COLUMN "linkedQuotationId" DROP NOT NULL;
