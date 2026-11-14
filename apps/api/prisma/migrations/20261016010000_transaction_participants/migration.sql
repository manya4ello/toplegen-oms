ALTER TABLE "sales_rfqs" ADD COLUMN "participantsJson" JSONB, ADD COLUMN "participantsVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sales_orders" ADD COLUMN "participantsJson" JSONB, ADD COLUMN "sourceQuotationSnapshotHash" TEXT;
ALTER TABLE "sales_quotations" ADD COLUMN "participantsVersion" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "acceptedRevisionJson" JSONB;
