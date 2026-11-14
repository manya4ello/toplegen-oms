-- FEAT-026: PO supplier confirmation tracking
ALTER TABLE "proc_purchase_orders" ADD COLUMN "supplierConfirmedAt" TIMESTAMP(3);
ALTER TABLE "proc_purchase_orders" ADD COLUMN "expectedShipDate" TEXT;

-- FEAT-028: SO agreed ship date
ALTER TABLE "sales_orders" ADD COLUMN "agreedShipDate" TEXT;
