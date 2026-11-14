-- BUG-069: Bill of Lading fields on shipment
ALTER TABLE "log_shipments" ADD COLUMN "billOfLadingNo" TEXT;
ALTER TABLE "log_shipments" ADD COLUMN "vesselName" TEXT;
ALTER TABLE "log_shipments" ADD COLUMN "voyageNo" TEXT;
ALTER TABLE "log_shipments" ADD COLUMN "portOfLoading" TEXT;
ALTER TABLE "log_shipments" ADD COLUMN "portOfDischarge" TEXT;
ALTER TABLE "log_shipments" ADD COLUMN "containerNo" TEXT;
