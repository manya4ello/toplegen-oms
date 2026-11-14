-- Historical baseline generated from schema.prisma at the parent of the
-- repository's first migration (commit 9a5afaf^, 2026-04-05 state).
-- Existing installations must adopt this baseline through the guarded
-- deployment migration script; clean databases execute it normally.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "auth_users" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "login" TEXT NOT NULL,
    "email" TEXT,
    "displayName" TEXT NOT NULL,
    "passwordHash" TEXT,
    "rolesJson" JSONB,
    "permissionsJson" JSONB,
    "languageCode" TEXT NOT NULL DEFAULT 'ru',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "portalCompanyId" UUID,
    "portalRole" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "auth_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_roles" (
    "code" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "permissionsJson" JSONB NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "auth_roles_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "auth_audit_events" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "actorUserId" UUID,
    "actorLogin" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" UUID,
    "entityLabel" TEXT,
    "detailJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_companies" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "legalName" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "countryCode" TEXT,
    "taxId" TEXT,
    "registrationId" TEXT,
    "managerName" TEXT,
    "city" TEXT,
    "notes" TEXT,
    "bankAccountsJson" JSONB,
    "addressesJson" JSONB,
    "salesContextJson" JSONB,
    "procurementContextJson" JSONB,
    "balancesJson" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "externalId" TEXT,
    "externalSource" TEXT,
    "externalSyncedAt" TIMESTAMP(3),
    "locallyModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_company_roles" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "roleType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_company_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_contacts" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "fullName" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "mobile" TEXT,
    "positionTitle" TEXT,
    "notes" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_products" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "internalCode" TEXT,
    "defaultName" TEXT NOT NULL,
    "description" TEXT,
    "brandName" TEXT,
    "manufacturerName" TEXT,
    "categoryName" TEXT,
    "baseUomCode" TEXT NOT NULL,
    "packagingJson" JSONB,
    "availabilityJson" JSONB,
    "procurementContextJson" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "externalId" TEXT,
    "externalSource" TEXT,
    "externalSyncedAt" TIMESTAMP(3),
    "locallyModified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_product_identifiers" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "identifierType" TEXT NOT NULL,
    "identifierValue" TEXT NOT NULL,
    "companyId" UUID,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "catalog_product_identifiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_supplier_product_links" (
    "id" UUID NOT NULL,
    "supplierCompanyId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "supplierProductCode" TEXT,
    "moq" DECIMAL(18,4),
    "qtyMultiple" DECIMAL(18,4),
    "leadTimeDays" INTEGER,
    "preferredFlag" BOOLEAN NOT NULL DEFAULT false,
    "lastKnownPrice" DECIMAL(18,6),
    "lastPriceCurrencyCode" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_supplier_product_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_intake_threads" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "sourceType" TEXT NOT NULL,
    "externalThreadRef" TEXT,
    "companyId" UUID,
    "contactId" UUID,
    "subject" TEXT,
    "senderText" TEXT,
    "latestMessagePreview" TEXT,
    "riskLevel" TEXT,
    "suggestedCompanyName" TEXT,
    "assignedUserName" TEXT,
    "linkedRfqId" TEXT,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_intake_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_intake_messages" (
    "id" UUID NOT NULL,
    "threadId" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "senderText" TEXT,
    "bodyText" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "parsedJson" JSONB,

    CONSTRAINT "sales_intake_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_rfqs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "rfqNo" TEXT NOT NULL,
    "sourceThreadId" UUID,
    "requesterCompanyId" UUID NOT NULL,
    "requesterContactId" UUID,
    "dealerCompanyId" UUID,
    "endCustomerCompanyId" UUID,
    "requesterCompanyName" TEXT NOT NULL,
    "requesterContactName" TEXT,
    "dealerCompanyName" TEXT,
    "endCustomerCompanyName" TEXT,
    "responsibleUserName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "targetResponseAt" TIMESTAMP(3),
    "outcomeType" TEXT,
    "lossReason" TEXT,
    "notes" TEXT,
    "nextAction" TEXT,
    "timelineJson" JSONB,
    "linkedQuotationsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_rfqs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_rfq_lines" (
    "id" UUID NOT NULL,
    "rfqId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "requestedText" TEXT NOT NULL,
    "productId" UUID,
    "productName" TEXT,
    "quantity" DECIMAL(18,4) NOT NULL,
    "uomCode" TEXT NOT NULL,
    "targetPrice" DECIMAL(18,6),
    "requestedDueDate" TIMESTAMP(3),
    "notes" TEXT,

    CONSTRAINT "sales_rfq_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_quotations" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "quotationNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "currentRevisionNo" INTEGER NOT NULL,
    "requesterCompanyName" TEXT NOT NULL,
    "responsibleUserName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "validUntil" TEXT NOT NULL,
    "linkedRfqNo" TEXT NOT NULL,
    "linkedRfqId" UUID NOT NULL,
    "notes" TEXT,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
    "approvalState" TEXT,
    "customerMessage" TEXT,
    "revisionsJson" JSONB NOT NULL,
    "linkedSalesOrderJson" JSONB,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_quotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_orders" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "orderNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "companyId" UUID,
    "customerCompanyName" TEXT NOT NULL,
    "responsibleUserName" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "promisedDate" TEXT NOT NULL,
    "linkedQuotationNo" TEXT NOT NULL,
    "linkedQuotationId" UUID NOT NULL,
    "linkedRfqNo" TEXT NOT NULL,
    "paymentTerms" TEXT NOT NULL,
    "incoterm" TEXT NOT NULL,
    "balanceSummary" TEXT NOT NULL,
    "nextAction" TEXT NOT NULL,
    "linesJson" JSONB NOT NULL,
    "fulfillmentJson" JSONB NOT NULL,
    "linkedQuotationJson" JSONB NOT NULL,
    "linkedShipmentsJson" JSONB NOT NULL,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proc_supplier_inquiries" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "inquiryNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "supplierCompanyName" TEXT NOT NULL,
    "linkedOrderNo" TEXT NOT NULL,
    "responsibleUser" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "linesCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proc_supplier_offers" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "offerNo" TEXT NOT NULL,
    "inquiryId" UUID NOT NULL,
    "supplierCompanyName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "leadTimeDays" INTEGER NOT NULL,
    "linkedOrderNo" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_supplier_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proc_purchase_orders" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "poNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "supplierCompanyName" TEXT NOT NULL,
    "responsibleUser" TEXT NOT NULL,
    "linkedOrderNo" TEXT NOT NULL,
    "totalAmount" TEXT NOT NULL,
    "etaDate" TEXT NOT NULL,
    "paymentTerms" TEXT NOT NULL,
    "incoterm" TEXT NOT NULL,
    "nextAction" TEXT NOT NULL,
    "linesJson" JSONB NOT NULL,
    "linkedSalesOrderJson" JSONB NOT NULL,
    "sourceOfferJson" JSONB NOT NULL,
    "linkedShipmentsJson" JSONB NOT NULL,
    "timelineJson" JSONB NOT NULL,
    "sourceOfferId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proc_purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "log_shipments" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "shipmentNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "routeLabel" TEXT NOT NULL,
    "logisticsOwner" TEXT NOT NULL,
    "linkedPurchaseOrderNo" TEXT,
    "linkedSalesOrderNo" TEXT,
    "etaDate" TEXT,
    "trackingRef" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "carrierName" TEXT NOT NULL,
    "fromLocation" TEXT NOT NULL,
    "toLocation" TEXT NOT NULL,
    "customsState" TEXT NOT NULL,
    "completionSummary" TEXT NOT NULL,
    "nextAction" TEXT NOT NULL,
    "linkedPurchaseOrderJson" JSONB,
    "linkedSalesOrderJson" JSONB,
    "milestonesJson" JSONB NOT NULL,
    "loadsJson" JSONB NOT NULL,
    "receiptsJson" JSONB NOT NULL,
    "summaryJson" JSONB NOT NULL,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "log_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "log_inventory_movements" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "movementNo" TEXT NOT NULL,
    "movementType" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "uom" TEXT NOT NULL,
    "fromBucket" TEXT,
    "toBucket" TEXT,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "referenceLabel" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "inventoryEffect" TEXT NOT NULL,
    "linkedShipmentJson" JSONB,
    "linkedPurchaseOrderJson" JSONB,
    "linkedSalesOrderJson" JSONB,
    "productBalanceJson" JSONB NOT NULL,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "log_inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_balance_entries" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "companyId" UUID NOT NULL,
    "companyName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceNo" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "dueDate" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "followUpOwner" TEXT,
    "followUpPriority" TEXT,
    "nextFollowUpAt" TEXT,
    "reconciliationState" TEXT,
    "resolutionOutcome" TEXT,
    "resolutionReason" TEXT,
    "resolutionDocumentId" UUID,
    "resolutionDocumentNo" TEXT,
    "reconciliationJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_balance_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sys_alerts" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "dueAt" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityLabel" TEXT NOT NULL,
    "acknowledgedAt" TEXT,
    "acknowledgedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sys_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_rules" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT NOT NULL,
    "triggerCategory" TEXT NOT NULL,
    "delayMinutes" INTEGER NOT NULL DEFAULT 0,
    "recipientType" TEXT NOT NULL,
    "recipientValue" TEXT,
    "channels" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_log" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "alertId" UUID NOT NULL,
    "ruleId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "recipientId" TEXT,
    "status" TEXT NOT NULL,
    "errorNote" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doc_linked_documents" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "documentNo" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "fileCount" INTEGER NOT NULL,
    "updatedAtText" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doc_linked_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doc_document_templates" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "documentType" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "htmlContent" TEXT NOT NULL,
    "variablesJson" JSONB,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doc_document_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "doc_generated_documents" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "htmlContent" TEXT NOT NULL,
    "sendStatus" TEXT NOT NULL DEFAULT 'created',
    "sentAt" TIMESTAMP(3),
    "createdByLogin" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doc_generated_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_list_imports" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierCompanyId" UUID NOT NULL,
    "supplierName" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fileName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "matchedRows" INTEGER NOT NULL DEFAULT 0,
    "unmatchedRows" INTEGER NOT NULL DEFAULT 0,
    "errorRows" INTEGER NOT NULL DEFAULT 0,
    "columnMappingJson" JSONB,
    "unmatchedJson" JSONB,
    "errorsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_list_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_price_list_profiles" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "supplierCompanyId" UUID NOT NULL,
    "columnMappingJson" JSONB NOT NULL,
    "lastUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplier_price_list_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ref_currencies" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_currencies_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "exchange_rates" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "fromCurrency" TEXT NOT NULL,
    "toCurrency" TEXT NOT NULL,
    "rate" DECIMAL(18,6) NOT NULL,
    "rateDate" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "landed_cost_entries" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "linkedEntityType" TEXT NOT NULL,
    "linkedEntityId" UUID NOT NULL,
    "linkedEntityNo" TEXT NOT NULL,
    "costType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "distributionMethod" TEXT NOT NULL,
    "distributedJson" JSONB,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "landed_cost_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_connections" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "accountEmail" TEXT NOT NULL,
    "displayName" TEXT,
    "accessToken" TEXT,
    "refreshToken" TEXT NOT NULL,
    "tokenExpiresAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "webhookHistoryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_sent_log" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "fromEmail" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyPreview" TEXT,
    "attachmentCount" INTEGER NOT NULL DEFAULT 0,
    "linkedEntityType" TEXT,
    "linkedEntityId" UUID,
    "linkedEntityNo" TEXT,
    "gmailMessageId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorName" TEXT NOT NULL,

    CONSTRAINT "email_sent_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ref_units_of_measure" (
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_units_of_measure_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "ref_brands" (
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_brands_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "ref_manufacturers" (
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_manufacturers_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "ref_categories" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_rules" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeValue" TEXT,
    "ruleType" TEXT NOT NULL,
    "ruleValue" DECIMAL(10,4) NOT NULL,
    "currencyCode" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_rule_change_log" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "ruleId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "changedBy" TEXT NOT NULL,
    "changeNote" TEXT,
    "snapshotJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pricing_rule_change_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trial_cases" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "caseNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "clientCompanyId" UUID NOT NULL,
    "clientCompanyName" TEXT NOT NULL,
    "clientContactName" TEXT,
    "responsibleUser" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3),
    "reportText" TEXT,
    "reportSubmittedAt" TIMESTAMP(3),
    "outcomeNote" TEXT,
    "convertedToOrderId" UUID,
    "convertedToOrderNo" TEXT,
    "notes" TEXT,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trial_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trial_items" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "productId" UUID,
    "productName" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "uomCode" TEXT NOT NULL,
    "unitPrice" DECIMAL(18,6),
    "currencyCode" TEXT,
    "notes" TEXT,

    CONSTRAINT "trial_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claims" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "claimNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "claimType" TEXT NOT NULL,
    "causeType" TEXT NOT NULL,
    "clientCompanyId" UUID NOT NULL,
    "clientCompanyName" TEXT NOT NULL,
    "responsibleUser" TEXT NOT NULL,
    "linkedOrderNo" TEXT,
    "linkedOrderId" UUID,
    "linkedShipmentNo" TEXT,
    "linkedShipmentId" UUID,
    "claimAmount" TEXT,
    "currencyCode" TEXT,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "notes" TEXT,
    "timelineJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_items" (
    "id" UUID NOT NULL,
    "claimId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "productId" UUID,
    "productName" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "uomCode" TEXT NOT NULL,
    "unitPrice" DECIMAL(18,6),
    "currencyCode" TEXT,
    "notes" TEXT,

    CONSTRAINT "claim_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messenger_connections" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "platform" TEXT NOT NULL,
    "botToken" TEXT,
    "webhookUrl" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "configJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "messenger_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messenger_user_links" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "platform" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "displayName" TEXT,
    "systemUserId" UUID,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "messenger_user_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_configs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL,
    "credentialsJson" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_sync_logs" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "recordsTotal" INTEGER NOT NULL DEFAULT 0,
    "recordsCreated" INTEGER NOT NULL DEFAULT 0,
    "recordsUpdated" INTEGER NOT NULL DEFAULT 0,
    "recordsSkipped" INTEGER NOT NULL DEFAULT 0,
    "errorNote" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "external_sync_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_documents" (
    "id" UUID NOT NULL,
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "docNo" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" UUID,
    "entityNo" TEXT,
    "companyId" UUID,
    "companyName" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'ILS',
    "totalAmount" DECIMAL(18,2) NOT NULL,
    "vatAmount" DECIMAL(18,2),
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "pdfUrl" TEXT,
    "rawJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fiscal_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "auth_users_login_key" ON "auth_users"("login");

-- CreateIndex
CREATE UNIQUE INDEX "auth_users_email_key" ON "auth_users"("email");

-- CreateIndex
CREATE INDEX "auth_users_tenantId_idx" ON "auth_users"("tenantId");

-- CreateIndex
CREATE INDEX "auth_users_portalCompanyId_idx" ON "auth_users"("portalCompanyId");

-- CreateIndex
CREATE INDEX "auth_audit_events_tenantId_idx" ON "auth_audit_events"("tenantId");

-- CreateIndex
CREATE INDEX "auth_audit_events_actorUserId_idx" ON "auth_audit_events"("actorUserId");

-- CreateIndex
CREATE INDEX "auth_audit_events_entityType_entityId_idx" ON "auth_audit_events"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "auth_audit_events_action_idx" ON "auth_audit_events"("action");

-- CreateIndex
CREATE INDEX "auth_audit_events_createdAt_idx" ON "auth_audit_events"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "crm_companies_tenantId_idx" ON "crm_companies"("tenantId");

-- CreateIndex
CREATE INDEX "crm_companies_legalName_idx" ON "crm_companies"("legalName");

-- CreateIndex
CREATE INDEX "crm_companies_displayName_idx" ON "crm_companies"("displayName");

-- CreateIndex
CREATE INDEX "crm_companies_taxId_idx" ON "crm_companies"("taxId");

-- CreateIndex
CREATE INDEX "crm_companies_externalId_externalSource_idx" ON "crm_companies"("externalId", "externalSource");

-- CreateIndex
CREATE UNIQUE INDEX "crm_company_roles_companyId_roleType_key" ON "crm_company_roles"("companyId", "roleType");

-- CreateIndex
CREATE INDEX "crm_contacts_companyId_idx" ON "crm_contacts"("companyId");

-- CreateIndex
CREATE INDEX "crm_contacts_email_idx" ON "crm_contacts"("email");

-- CreateIndex
CREATE INDEX "crm_contacts_fullName_idx" ON "crm_contacts"("fullName");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_products_internalCode_key" ON "catalog_products"("internalCode");

-- CreateIndex
CREATE INDEX "catalog_products_tenantId_idx" ON "catalog_products"("tenantId");

-- CreateIndex
CREATE INDEX "catalog_products_brandName_idx" ON "catalog_products"("brandName");

-- CreateIndex
CREATE INDEX "catalog_products_manufacturerName_idx" ON "catalog_products"("manufacturerName");

-- CreateIndex
CREATE INDEX "catalog_products_categoryName_idx" ON "catalog_products"("categoryName");

-- CreateIndex
CREATE INDEX "catalog_products_defaultName_idx" ON "catalog_products"("defaultName");

-- CreateIndex
CREATE INDEX "catalog_products_externalId_externalSource_idx" ON "catalog_products"("externalId", "externalSource");

-- CreateIndex
CREATE INDEX "catalog_product_identifiers_productId_idx" ON "catalog_product_identifiers"("productId");

-- CreateIndex
CREATE INDEX "catalog_product_identifiers_identifierType_identifierValue_idx" ON "catalog_product_identifiers"("identifierType", "identifierValue");

-- CreateIndex
CREATE INDEX "catalog_product_identifiers_companyId_idx" ON "catalog_product_identifiers"("companyId");

-- CreateIndex
CREATE INDEX "catalog_supplier_product_links_supplierCompanyId_idx" ON "catalog_supplier_product_links"("supplierCompanyId");

-- CreateIndex
CREATE INDEX "catalog_supplier_product_links_productId_idx" ON "catalog_supplier_product_links"("productId");

-- CreateIndex
CREATE INDEX "catalog_supplier_product_links_supplierProductCode_idx" ON "catalog_supplier_product_links"("supplierProductCode");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_supplier_product_links_supplierCompanyId_productId_key" ON "catalog_supplier_product_links"("supplierCompanyId", "productId");

-- CreateIndex
CREATE INDEX "sales_intake_threads_tenantId_idx" ON "sales_intake_threads"("tenantId");

-- CreateIndex
CREATE INDEX "sales_intake_threads_status_idx" ON "sales_intake_threads"("status");

-- CreateIndex
CREATE INDEX "sales_intake_threads_assignedUserName_idx" ON "sales_intake_threads"("assignedUserName");

-- CreateIndex
CREATE INDEX "sales_intake_threads_companyId_idx" ON "sales_intake_threads"("companyId");

-- CreateIndex
CREATE INDEX "sales_intake_messages_threadId_receivedAt_idx" ON "sales_intake_messages"("threadId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "sales_rfqs_rfqNo_key" ON "sales_rfqs"("rfqNo");

-- CreateIndex
CREATE INDEX "sales_rfqs_tenantId_idx" ON "sales_rfqs"("tenantId");

-- CreateIndex
CREATE INDEX "sales_rfqs_status_idx" ON "sales_rfqs"("status");

-- CreateIndex
CREATE INDEX "sales_rfqs_responsibleUserName_idx" ON "sales_rfqs"("responsibleUserName");

-- CreateIndex
CREATE INDEX "sales_rfqs_requesterCompanyId_idx" ON "sales_rfqs"("requesterCompanyId");

-- CreateIndex
CREATE INDEX "sales_rfqs_dealerCompanyId_idx" ON "sales_rfqs"("dealerCompanyId");

-- CreateIndex
CREATE INDEX "sales_rfqs_endCustomerCompanyId_idx" ON "sales_rfqs"("endCustomerCompanyId");

-- CreateIndex
CREATE INDEX "sales_rfqs_receivedAt_idx" ON "sales_rfqs"("receivedAt" DESC);

-- CreateIndex
CREATE INDEX "sales_rfq_lines_rfqId_idx" ON "sales_rfq_lines"("rfqId");

-- CreateIndex
CREATE INDEX "sales_rfq_lines_productId_idx" ON "sales_rfq_lines"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_rfq_lines_rfqId_lineNo_key" ON "sales_rfq_lines"("rfqId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "sales_quotations_quotationNo_key" ON "sales_quotations"("quotationNo");

-- CreateIndex
CREATE INDEX "sales_quotations_tenantId_idx" ON "sales_quotations"("tenantId");

-- CreateIndex
CREATE INDEX "sales_quotations_linkedRfqId_idx" ON "sales_quotations"("linkedRfqId");

-- CreateIndex
CREATE INDEX "sales_quotations_status_idx" ON "sales_quotations"("status");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_orderNo_key" ON "sales_orders"("orderNo");

-- CreateIndex
CREATE INDEX "sales_orders_tenantId_idx" ON "sales_orders"("tenantId");

-- CreateIndex
CREATE INDEX "sales_orders_linkedQuotationId_idx" ON "sales_orders"("linkedQuotationId");

-- CreateIndex
CREATE INDEX "sales_orders_companyId_idx" ON "sales_orders"("companyId");

-- CreateIndex
CREATE INDEX "sales_orders_status_idx" ON "sales_orders"("status");

-- CreateIndex
CREATE UNIQUE INDEX "proc_supplier_inquiries_inquiryNo_key" ON "proc_supplier_inquiries"("inquiryNo");

-- CreateIndex
CREATE INDEX "proc_supplier_inquiries_tenantId_idx" ON "proc_supplier_inquiries"("tenantId");

-- CreateIndex
CREATE INDEX "proc_supplier_inquiries_linkedOrderNo_idx" ON "proc_supplier_inquiries"("linkedOrderNo");

-- CreateIndex
CREATE INDEX "proc_supplier_inquiries_status_idx" ON "proc_supplier_inquiries"("status");

-- CreateIndex
CREATE UNIQUE INDEX "proc_supplier_offers_offerNo_key" ON "proc_supplier_offers"("offerNo");

-- CreateIndex
CREATE INDEX "proc_supplier_offers_tenantId_idx" ON "proc_supplier_offers"("tenantId");

-- CreateIndex
CREATE INDEX "proc_supplier_offers_inquiryId_idx" ON "proc_supplier_offers"("inquiryId");

-- CreateIndex
CREATE INDEX "proc_supplier_offers_linkedOrderNo_idx" ON "proc_supplier_offers"("linkedOrderNo");

-- CreateIndex
CREATE INDEX "proc_supplier_offers_status_idx" ON "proc_supplier_offers"("status");

-- CreateIndex
CREATE UNIQUE INDEX "proc_purchase_orders_poNo_key" ON "proc_purchase_orders"("poNo");

-- CreateIndex
CREATE INDEX "proc_purchase_orders_tenantId_idx" ON "proc_purchase_orders"("tenantId");

-- CreateIndex
CREATE INDEX "proc_purchase_orders_linkedOrderNo_idx" ON "proc_purchase_orders"("linkedOrderNo");

-- CreateIndex
CREATE INDEX "proc_purchase_orders_sourceOfferId_idx" ON "proc_purchase_orders"("sourceOfferId");

-- CreateIndex
CREATE INDEX "proc_purchase_orders_status_idx" ON "proc_purchase_orders"("status");

-- CreateIndex
CREATE UNIQUE INDEX "log_shipments_shipmentNo_key" ON "log_shipments"("shipmentNo");

-- CreateIndex
CREATE INDEX "log_shipments_tenantId_idx" ON "log_shipments"("tenantId");

-- CreateIndex
CREATE INDEX "log_shipments_linkedPurchaseOrderNo_idx" ON "log_shipments"("linkedPurchaseOrderNo");

-- CreateIndex
CREATE INDEX "log_shipments_linkedSalesOrderNo_idx" ON "log_shipments"("linkedSalesOrderNo");

-- CreateIndex
CREATE INDEX "log_shipments_status_idx" ON "log_shipments"("status");

-- CreateIndex
CREATE UNIQUE INDEX "log_inventory_movements_movementNo_key" ON "log_inventory_movements"("movementNo");

-- CreateIndex
CREATE INDEX "log_inventory_movements_tenantId_idx" ON "log_inventory_movements"("tenantId");

-- CreateIndex
CREATE INDEX "log_inventory_movements_productId_idx" ON "log_inventory_movements"("productId");

-- CreateIndex
CREATE INDEX "log_inventory_movements_movementType_idx" ON "log_inventory_movements"("movementType");

-- CreateIndex
CREATE INDEX "log_inventory_movements_effectiveAt_idx" ON "log_inventory_movements"("effectiveAt");

-- CreateIndex
CREATE INDEX "fin_balance_entries_tenantId_idx" ON "fin_balance_entries"("tenantId");

-- CreateIndex
CREATE INDEX "fin_balance_entries_companyId_idx" ON "fin_balance_entries"("companyId");

-- CreateIndex
CREATE INDEX "fin_balance_entries_kind_idx" ON "fin_balance_entries"("kind");

-- CreateIndex
CREATE INDEX "fin_balance_entries_status_idx" ON "fin_balance_entries"("status");

-- CreateIndex
CREATE INDEX "sys_alerts_tenantId_idx" ON "sys_alerts"("tenantId");

-- CreateIndex
CREATE INDEX "sys_alerts_status_idx" ON "sys_alerts"("status");

-- CreateIndex
CREATE INDEX "sys_alerts_severity_idx" ON "sys_alerts"("severity");

-- CreateIndex
CREATE INDEX "sys_alerts_entityType_entityId_idx" ON "sys_alerts"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "notification_rules_tenantId_idx" ON "notification_rules"("tenantId");

-- CreateIndex
CREATE INDEX "notification_rules_triggerCategory_idx" ON "notification_rules"("triggerCategory");

-- CreateIndex
CREATE INDEX "notification_log_tenantId_idx" ON "notification_log"("tenantId");

-- CreateIndex
CREATE INDEX "notification_log_alertId_idx" ON "notification_log"("alertId");

-- CreateIndex
CREATE INDEX "doc_linked_documents_tenantId_idx" ON "doc_linked_documents"("tenantId");

-- CreateIndex
CREATE INDEX "doc_linked_documents_entityType_entityId_idx" ON "doc_linked_documents"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "doc_linked_documents_documentType_idx" ON "doc_linked_documents"("documentType");

-- CreateIndex
CREATE INDEX "doc_document_templates_tenantId_idx" ON "doc_document_templates"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "doc_document_templates_documentType_language_key" ON "doc_document_templates"("documentType", "language");

-- CreateIndex
CREATE INDEX "doc_generated_documents_tenantId_idx" ON "doc_generated_documents"("tenantId");

-- CreateIndex
CREATE INDEX "doc_generated_documents_entityType_entityId_idx" ON "doc_generated_documents"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "doc_generated_documents_documentType_idx" ON "doc_generated_documents"("documentType");

-- CreateIndex
CREATE INDEX "price_list_imports_tenantId_idx" ON "price_list_imports"("tenantId");

-- CreateIndex
CREATE INDEX "price_list_imports_supplierCompanyId_idx" ON "price_list_imports"("supplierCompanyId");

-- CreateIndex
CREATE INDEX "price_list_imports_importedAt_idx" ON "price_list_imports"("importedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_price_list_profiles_supplierCompanyId_key" ON "supplier_price_list_profiles"("supplierCompanyId");

-- CreateIndex
CREATE INDEX "supplier_price_list_profiles_tenantId_idx" ON "supplier_price_list_profiles"("tenantId");

-- CreateIndex
CREATE INDEX "exchange_rates_tenantId_idx" ON "exchange_rates"("tenantId");

-- CreateIndex
CREATE INDEX "exchange_rates_fromCurrency_toCurrency_rateDate_idx" ON "exchange_rates"("fromCurrency", "toCurrency", "rateDate");

-- CreateIndex
CREATE UNIQUE INDEX "exchange_rates_fromCurrency_toCurrency_rateDate_source_key" ON "exchange_rates"("fromCurrency", "toCurrency", "rateDate", "source");

-- CreateIndex
CREATE INDEX "landed_cost_entries_tenantId_idx" ON "landed_cost_entries"("tenantId");

-- CreateIndex
CREATE INDEX "landed_cost_entries_linkedEntityType_linkedEntityId_idx" ON "landed_cost_entries"("linkedEntityType", "linkedEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "email_connections_accountEmail_key" ON "email_connections"("accountEmail");

-- CreateIndex
CREATE INDEX "email_connections_tenantId_idx" ON "email_connections"("tenantId");

-- CreateIndex
CREATE INDEX "email_sent_log_tenantId_idx" ON "email_sent_log"("tenantId");

-- CreateIndex
CREATE INDEX "email_sent_log_linkedEntityType_linkedEntityId_idx" ON "email_sent_log"("linkedEntityType", "linkedEntityId");

-- CreateIndex
CREATE INDEX "ref_categories_parentId_idx" ON "ref_categories"("parentId");

-- CreateIndex
CREATE INDEX "pricing_rules_tenantId_idx" ON "pricing_rules"("tenantId");

-- CreateIndex
CREATE INDEX "pricing_rules_scopeType_scopeValue_idx" ON "pricing_rules"("scopeType", "scopeValue");

-- CreateIndex
CREATE INDEX "pricing_rules_isActive_idx" ON "pricing_rules"("isActive");

-- CreateIndex
CREATE INDEX "pricing_rule_change_log_tenantId_idx" ON "pricing_rule_change_log"("tenantId");

-- CreateIndex
CREATE INDEX "pricing_rule_change_log_ruleId_idx" ON "pricing_rule_change_log"("ruleId");

-- CreateIndex
CREATE UNIQUE INDEX "trial_cases_caseNo_key" ON "trial_cases"("caseNo");

-- CreateIndex
CREATE INDEX "trial_cases_tenantId_idx" ON "trial_cases"("tenantId");

-- CreateIndex
CREATE INDEX "trial_cases_status_idx" ON "trial_cases"("status");

-- CreateIndex
CREATE INDEX "trial_cases_clientCompanyId_idx" ON "trial_cases"("clientCompanyId");

-- CreateIndex
CREATE INDEX "trial_cases_responsibleUser_idx" ON "trial_cases"("responsibleUser");

-- CreateIndex
CREATE INDEX "trial_cases_dueAt_idx" ON "trial_cases"("dueAt");

-- CreateIndex
CREATE INDEX "trial_items_caseId_idx" ON "trial_items"("caseId");

-- CreateIndex
CREATE INDEX "trial_items_productId_idx" ON "trial_items"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "trial_items_caseId_lineNo_key" ON "trial_items"("caseId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "claims_claimNo_key" ON "claims"("claimNo");

-- CreateIndex
CREATE INDEX "claims_tenantId_idx" ON "claims"("tenantId");

-- CreateIndex
CREATE INDEX "claims_status_idx" ON "claims"("status");

-- CreateIndex
CREATE INDEX "claims_claimType_idx" ON "claims"("claimType");

-- CreateIndex
CREATE INDEX "claims_clientCompanyId_idx" ON "claims"("clientCompanyId");

-- CreateIndex
CREATE INDEX "claims_linkedOrderId_idx" ON "claims"("linkedOrderId");

-- CreateIndex
CREATE INDEX "claim_items_claimId_idx" ON "claim_items"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "claim_items_claimId_lineNo_key" ON "claim_items"("claimId", "lineNo");

-- CreateIndex
CREATE INDEX "messenger_connections_tenantId_idx" ON "messenger_connections"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "messenger_connections_tenantId_platform_key" ON "messenger_connections"("tenantId", "platform");

-- CreateIndex
CREATE INDEX "messenger_user_links_tenantId_idx" ON "messenger_user_links"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "messenger_user_links_tenantId_platform_platformUserId_key" ON "messenger_user_links"("tenantId", "platform", "platformUserId");

-- CreateIndex
CREATE INDEX "integration_configs_tenantId_idx" ON "integration_configs"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_configs_tenantId_provider_key" ON "integration_configs"("tenantId", "provider");

-- CreateIndex
CREATE INDEX "external_sync_logs_tenantId_idx" ON "external_sync_logs"("tenantId");

-- CreateIndex
CREATE INDEX "external_sync_logs_provider_entityType_idx" ON "external_sync_logs"("provider", "entityType");

-- CreateIndex
CREATE INDEX "external_sync_logs_startedAt_idx" ON "external_sync_logs"("startedAt" DESC);

-- CreateIndex
CREATE INDEX "fiscal_documents_tenantId_idx" ON "fiscal_documents"("tenantId");

-- CreateIndex
CREATE INDEX "fiscal_documents_entityType_entityId_idx" ON "fiscal_documents"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "fiscal_documents_companyId_idx" ON "fiscal_documents"("companyId");

-- CreateIndex
CREATE INDEX "fiscal_documents_docType_idx" ON "fiscal_documents"("docType");

-- CreateIndex
CREATE INDEX "fiscal_documents_issuedAt_idx" ON "fiscal_documents"("issuedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_documents_provider_externalId_key" ON "fiscal_documents"("provider", "externalId");

-- AddForeignKey
ALTER TABLE "crm_company_roles" ADD CONSTRAINT "crm_company_roles_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_product_identifiers" ADD CONSTRAINT "catalog_product_identifiers_productId_fkey" FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_product_identifiers" ADD CONSTRAINT "catalog_product_identifiers_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_supplier_product_links" ADD CONSTRAINT "catalog_supplier_product_links_supplierCompanyId_fkey" FOREIGN KEY ("supplierCompanyId") REFERENCES "crm_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_supplier_product_links" ADD CONSTRAINT "catalog_supplier_product_links_productId_fkey" FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_intake_threads" ADD CONSTRAINT "sales_intake_threads_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_intake_threads" ADD CONSTRAINT "sales_intake_threads_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "crm_contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_intake_messages" ADD CONSTRAINT "sales_intake_messages_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "sales_intake_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_sourceThreadId_fkey" FOREIGN KEY ("sourceThreadId") REFERENCES "sales_intake_threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_requesterCompanyId_fkey" FOREIGN KEY ("requesterCompanyId") REFERENCES "crm_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_requesterContactId_fkey" FOREIGN KEY ("requesterContactId") REFERENCES "crm_contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_dealerCompanyId_fkey" FOREIGN KEY ("dealerCompanyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfqs" ADD CONSTRAINT "sales_rfqs_endCustomerCompanyId_fkey" FOREIGN KEY ("endCustomerCompanyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfq_lines" ADD CONSTRAINT "sales_rfq_lines_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "sales_rfqs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_rfq_lines" ADD CONSTRAINT "sales_rfq_lines_productId_fkey" FOREIGN KEY ("productId") REFERENCES "catalog_products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "crm_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trial_items" ADD CONSTRAINT "trial_items_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "trial_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_items" ADD CONSTRAINT "claim_items_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
