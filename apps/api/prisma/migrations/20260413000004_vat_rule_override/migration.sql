-- AlterTable: add vatRuleId override to companies and quotations
ALTER TABLE "crm_companies" ADD COLUMN "vatRuleId" UUID;
ALTER TABLE "sales_quotations" ADD COLUMN "vatRuleId" UUID;
