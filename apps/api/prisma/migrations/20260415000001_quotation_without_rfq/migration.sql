-- Make linkedRfqNo and linkedRfqId nullable on sales_quotations
-- so quotations can be created without an RFQ link.
ALTER TABLE "sales_quotations" ALTER COLUMN "linkedRfqNo" DROP NOT NULL;
ALTER TABLE "sales_quotations" ALTER COLUMN "linkedRfqId" DROP NOT NULL;
