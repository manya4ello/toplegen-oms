-- CreateTable
CREATE TABLE "sales_order_documentary_links" (
    "tenantId" TEXT NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "rfqId" UUID,
    "quotationId" UUID,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "sales_order_documentary_links_pkey" PRIMARY KEY ("tenantId","salesOrderId"),
    CONSTRAINT "sales_order_documentary_link_shape" CHECK ("revision" > 0 AND ("quotationId" IS NULL OR "rfqId" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "sales_order_documentary_link_changes" (
    "tenantId" TEXT NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "rfqId" UUID,
    "quotationId" UUID,
    "previousRfqId" UUID,
    "previousQuoteId" UUID,
    "actorUserId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_order_documentary_link_changes_pkey" PRIMARY KEY ("tenantId","salesOrderId","revision")
);

-- CreateIndex
CREATE INDEX "sales_order_documentary_links_tenantId_rfqId_idx" ON "sales_order_documentary_links"("tenantId", "rfqId");

-- CreateIndex
CREATE INDEX "sales_order_documentary_links_tenantId_quotationId_idx" ON "sales_order_documentary_links"("tenantId", "quotationId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_order_documentary_link_operation_key" ON "sales_order_documentary_link_changes"("tenantId", "salesOrderId", "operationKeyHash");

-- CreateIndex
CREATE UNIQUE INDEX "sales_rfqs_tenantId_id_key" ON "sales_rfqs"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "sales_order_documentary_links" ADD CONSTRAINT "sales_order_documentary_links_tenantId_salesOrderId_fkey" FOREIGN KEY ("tenantId", "salesOrderId") REFERENCES "sales_orders"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_documentary_links" ADD CONSTRAINT "sales_order_documentary_links_tenantId_rfqId_fkey" FOREIGN KEY ("tenantId", "rfqId") REFERENCES "sales_rfqs"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_documentary_links" ADD CONSTRAINT "sales_order_documentary_links_tenantId_quotationId_fkey" FOREIGN KEY ("tenantId", "quotationId") REFERENCES "sales_quotations"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_documentary_link_changes" ADD CONSTRAINT "sales_order_documentary_link_changes_tenantId_salesOrderId_fkey" FOREIGN KEY ("tenantId", "salesOrderId") REFERENCES "sales_order_documentary_links"("tenantId", "salesOrderId") ON DELETE CASCADE ON UPDATE CASCADE;
