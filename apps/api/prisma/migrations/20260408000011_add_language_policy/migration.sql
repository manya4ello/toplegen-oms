-- Migration: add_language_policy
-- Adds language policy fields to CrmCompany, CrmContact, Tenant, DocGeneratedDocument
-- and updates DocDocumentTemplate unique constraint to include tenantId

-- Tenant: defaultDocumentLanguage
ALTER TABLE "tenants"
  ADD COLUMN "defaultDocumentLanguage" TEXT NOT NULL DEFAULT 'ru';

-- CrmCompany: communicationLanguage, legalNameLatin, aliases
ALTER TABLE "crm_companies"
  ADD COLUMN "communicationLanguage" TEXT,
  ADD COLUMN "legalNameLatin" TEXT,
  ADD COLUMN "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX "crm_companies_legalNameLatin_idx" ON "crm_companies"("legalNameLatin");
CREATE INDEX "crm_companies_communicationLanguage_idx" ON "crm_companies"("communicationLanguage");

-- CrmContact: communicationLanguage, fullNameLatin
ALTER TABLE "crm_contacts"
  ADD COLUMN "communicationLanguage" TEXT,
  ADD COLUMN "fullNameLatin" TEXT;

-- DocGeneratedDocument: documentLanguageSource
ALTER TABLE "doc_generated_documents"
  ADD COLUMN "documentLanguageSource" TEXT NOT NULL DEFAULT 'user_selected';

-- DocDocumentTemplate: replace unique([documentType, language]) with unique([tenantId, documentType, language])
ALTER TABLE "doc_document_templates"
  DROP CONSTRAINT IF EXISTS "doc_document_templates_documentType_language_key";

ALTER TABLE "doc_document_templates"
  ADD CONSTRAINT "doc_document_templates_tenantId_documentType_language_key"
  UNIQUE ("tenantId", "documentType", "language");
