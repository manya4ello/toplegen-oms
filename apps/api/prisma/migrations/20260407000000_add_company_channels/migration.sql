-- CreateTable
CREATE TABLE "crm_company_channels" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "companyId" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "label" TEXT,
    "capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_company_channels_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_company_channels_companyId_idx" ON "crm_company_channels"("companyId");

-- CreateIndex
CREATE INDEX "crm_company_channels_tenantId_idx" ON "crm_company_channels"("tenantId");

-- AddForeignKey
ALTER TABLE "crm_company_channels" ADD CONSTRAINT "crm_company_channels_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
