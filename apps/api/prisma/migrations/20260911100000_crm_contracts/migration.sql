-- CreateTable
CREATE TABLE "crm_contracts" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "companyId" UUID NOT NULL,
    "contractNo" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "numberNormalized" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "signedOn" TIMESTAMP(3),
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "ceilingAmount" DECIMAL(18,2),
    "currencyCode" TEXT,
    "notes" TEXT,
    "createdByUserId" UUID NOT NULL,
    "createdByName" TEXT NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" UUID,
    "voidedByName" TEXT,
    "voidReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_contracts_tenant_company_number_idx" ON "crm_contracts"("tenantId", "companyId", "numberNormalized");

-- CreateIndex
CREATE INDEX "crm_contracts_company_id_idx" ON "crm_contracts"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "crm_contracts_tenant_contract_no_key" ON "crm_contracts"("tenantId", "contractNo");

-- AddForeignKey
ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
