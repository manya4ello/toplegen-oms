import { Prisma } from '@prisma/client';
import { TENANT_SCOPED_MODELS } from './prisma.service';

// Risk: a tenant-owned table outside TENANT_SCOPED_MODELS gets no automatic tenantId filter from
// the guard; only the hand-written where clauses keep tenants apart. On 2026-11-12, 70 of 168
// such models were outside the set (product finding 57). Which of them should be guarded is a
// product decision; this test only stops the list from growing silently: a new tenant-owned model
// must be added to the set, or consciously to the list below.
const KNOWN_UNGUARDED = new Set([
  'AiEmployee',
  'AiEvaluationRun',
  'AiExecutionMetric',
  'AiProviderProfile',
  'AiProviderRoute',
  'CaptureBaseline',
  'CaptureBaselineMetric',
  'CaptureEvent',
  'CaptureMetricEvidence',
  'CaptureOperationalLink',
  'CaptureRecord',
  'CaptureSourceRun',
  'CommunicationDeliveryAttempt',
  'CommunicationMessageLink',
  'CommunicationPolicy',
  'CommunicationTransportBinding',
  'CrmContract',
  'EmailOAuthAuthorization',
  'EmailSecurityState',
  'FinBalanceAdjustment',
  'FinBalanceDiscrepancy',
  'FinBalanceEvent',
  'FinBalanceOperation',
  'FinLiquiditySnapshot',
  'FinMarginSnapshot',
  'FinVatRecovery',
  'FiscalDocumentOperation',
  'InboxCleanupItem',
  'InboxCleanupRun',
  'InboxThreadRead',
  'LandedCostAllocation',
  'LogInventoryAllocation',
  'LogShipmentDiscrepancy',
  'LogShipmentEvent',
  'LogShipmentLine',
  'LogShipmentNotificationDelivery',
  'LogShipmentOperation',
  'McpOAuthAuthorizationCode',
  'McpOAuthGrant',
  'PriceListImportStagedPrice',
  'ProcDemandAward',
  'ProcDemandAwardOperation',
  'ProcDemandGroup',
  'ProcDirectTradeRecord',
  'ProcPurchaseOrderCommunication',
  'ProcPurchaseOrderLine',
  'ProcPurchaseOrderOperation',
  'ProcPurchaseOrderReceiptImport',
  'ProcSourcingOperation',
  'ProcSupplierEvidenceExtraction',
  'ProcSupplierInquiryDelivery',
  'ProcSupplierInquiryDeliveryAttempt',
  'ProcSupplierInquiryDeliveryOperation',
  'ProcSupplierInquiryLine',
  'ProcSupplierParseEvidenceBinding',
  'ProcSupplierResponse',
  'ProcSupplierResponseEvidenceArtifact',
  'ProcSupplierResponseEvidenceOperation',
  'ProcSupplierResponseOperation',
  'ProcSupplierResponseRevision',
  'ProcSupplierResponseRevisionLine',
  'SalesIntakeEmailAttachment',
  'SalesOrderDirectOperation',
  'SalesQuotationApprovalOperation',
  'SalesQuotationDelivery',
  'SalesQuotationDeliveryAttempt',
  'SalesQuotationDeliveryOperation',
  'TaskEvent',
  'TenantApplication',
  'UserSavedView',
]);

const tenantOwned = Prisma.dmmf.datamodel.models
  .filter((model) => model.fields.some((field) => field.name === 'tenantId'))
  .map((model) => model.name);

describe('tenant-owned Prisma models', () => {
  it('are each either guarded or a known, recorded exception', () => {
    const unclassified = tenantOwned.filter((name) => !TENANT_SCOPED_MODELS.has(name) && !KNOWN_UNGUARDED.has(name));
    expect(unclassified).toEqual([]);
  });

  it('keep the exception list honest: a guarded or removed model leaves it', () => {
    const stale = [...KNOWN_UNGUARDED].filter((name) => TENANT_SCOPED_MODELS.has(name) || !tenantOwned.includes(name));
    expect(stale).toEqual([]);
  });

  it('guard only real tenant-owned models', () => {
    expect([...TENANT_SCOPED_MODELS].filter((name) => !tenantOwned.includes(name))).toEqual([]);
  });
});
