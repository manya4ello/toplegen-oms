CREATE TABLE "proc_demand_award_operations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "demandGroupId" UUID NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "operationKeyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_demand_award_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "proc_demand_awards" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "operationId" UUID NOT NULL,
    "demandGroupId" UUID NOT NULL,
    "demandItemId" UUID NOT NULL,
    "offerId" UUID NOT NULL,
    "offerLineId" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "unitPrice" DECIMAL(18,6) NOT NULL,
    "currency" TEXT NOT NULL,
    "unitPriceBase" DECIMAL(18,6),
    "baseCurrency" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3),
    "moq" DECIMAL(18,6),
    "multiples" DECIMAL(18,6),
    "supplierName" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proc_demand_awards_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "proc_demand_award_operations_tenantId_actorUserId_operationKeyHash_key"
ON "proc_demand_award_operations"("tenantId", "actorUserId", "operationKeyHash");

CREATE INDEX "proc_demand_award_operations_tenantId_demandGroupId_idx"
ON "proc_demand_award_operations"("tenantId", "demandGroupId");

CREATE UNIQUE INDEX "proc_demand_awards_operationId_offerLineId_key"
ON "proc_demand_awards"("operationId", "offerLineId");

CREATE INDEX "proc_demand_awards_tenantId_demandGroupId_idx"
ON "proc_demand_awards"("tenantId", "demandGroupId");

CREATE INDEX "proc_demand_awards_tenantId_demandItemId_idx"
ON "proc_demand_awards"("tenantId", "demandItemId");

CREATE INDEX "proc_demand_awards_offerId_idx" ON "proc_demand_awards"("offerId");
CREATE INDEX "proc_demand_awards_offerLineId_idx" ON "proc_demand_awards"("offerLineId");

ALTER TABLE "proc_demand_award_operations"
ADD CONSTRAINT "proc_demand_award_operations_demandGroupId_fkey"
FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_awards"
ADD CONSTRAINT "proc_demand_awards_operationId_fkey"
FOREIGN KEY ("operationId") REFERENCES "proc_demand_award_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_awards"
ADD CONSTRAINT "proc_demand_awards_demandGroupId_fkey"
FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_awards"
ADD CONSTRAINT "proc_demand_awards_demandItemId_fkey"
FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_awards"
ADD CONSTRAINT "proc_demand_awards_offerId_fkey"
FOREIGN KEY ("offerId") REFERENCES "proc_supplier_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "proc_demand_awards"
ADD CONSTRAINT "proc_demand_awards_offerLineId_fkey"
FOREIGN KEY ("offerLineId") REFERENCES "proc_supplier_offer_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
