-- AlterTable: add managerUserId to crm_companies for role-based filtering
ALTER TABLE "crm_companies" ADD COLUMN "managerUserId" TEXT;
CREATE INDEX "crm_companies_managerUserId_idx" ON "crm_companies"("managerUserId");
