-- AlterTable
ALTER TABLE "tenants" ADD COLUMN "aiEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "tenants" ADD COLUMN "aiConsentGivenAt" TIMESTAMP(3);
ALTER TABLE "tenants" ADD COLUMN "aiConsentGivenBy" TEXT;
