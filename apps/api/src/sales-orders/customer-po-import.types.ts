import type {
  IntakeApplyRequest,
  IntakeCanonicalEntity,
  IntakeJsonObject,
  IntakeReceipt,
  IntakeSourceDescriptor,
  ReviewedIntakeSource,
} from '../external-intake/external-intake.types';

export type CustomerPoExecutionAssessment =
  | 'not_executed'
  | 'executed'
  | 'unknown';
/** Literal evidence; never payment, receipt or stock commands. */
export interface CustomerPoSourceFacts {
  customerParty?: string;
  supplierParty?: string;
  declaredGoodsTotal?: string;
  declaredTotal?: string;
  taxAmount?: string;
  taxRate?: string;
  paymentAssessment?: 'paid' | 'unpaid' | 'partial' | 'unknown';
  deliveryAssessment?: 'delivered' | 'partial' | 'not_delivered' | 'unknown';
}
export interface CustomerPoImportInput {
  customerCompanyId: string;
  sourceReference: string;
  sourceIssuedAt: string;
  executionAssessment: CustomerPoExecutionAssessment;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  sourceFacts?: CustomerPoSourceFacts;
  lines: Array<{
    lineId: string;
    productId?: string | null;
    requestedText: string;
    quantity: number;
    uom?: string;
    unitPrice: number;
  }>;
  files: IntakeSourceDescriptor[];
}
/** HTTP derives operationKey from Idempotency-Key, never accepts replacement facts. */
export type CustomerPoImportApplyRequest = Omit<
  IntakeApplyRequest,
  'operationKey'
>;
export interface CustomerPoImportPreview {
  previewId: string;
  previewHash: string;
  expiresAt: string;
  input: IntakeJsonObject;
  ledgerStatus: 'previewed' | 'expired' | 'applying' | 'applied';
  status: 'ready' | 'existing_draft' | 'existing_history' | 'unsupported' | 'conflict';
  canApply: boolean;
  reason?: string;
  customer: { id: string; name: string };
  purchaseOrder: { number: string; issuedAt: string };
  lineCount: number;
  unmatchedLineCount: number;
  unmatchedLines: Array<{
    lineId: string;
    requestedText: string;
    productId: null;
  }>;
  existingOrder?: { id: string; orderNo: string; status: string };
  reconciliation: IntakeJsonObject;
  files: ReviewedIntakeSource[];
  canonicalEntities: IntakeCanonicalEntity[];
  receipt: IntakeReceipt | null;
  deliveryPromiseRequiresConfirmation: true;
}
