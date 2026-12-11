import type { SupplierPriceSchedule } from '../procurement/supplier-price-tiers';
export type SupplierOfferParseStatus = 'pending' | 'parsed' | 'failed';

export type SupplierOfferRevisionKind = 'extracted' | 'manual_correction';
export type SupplierOfferRevisionStatus = 'draft' | 'reviewed';
export type SupplierOfferLineDisposition = 'unresolved' | 'quoted' | 'no_bid';

export interface SupplierOfferInquiryLine {
  id: string;
  lineNo: number;
  requestedText: string;
  quantity: string;
  uom: string;
  requestedDueDate: string | null;
  supplierProductCode: string | null;
}

export interface SupplierOfferInquiryCandidate {
  id: string;
  inquiryNo: string;
  status: string;
  requestedAt: string;
  demandGroupId: string | null;
  lines: SupplierOfferInquiryLine[];
}

export interface SupplierOfferSourcePreview {
  messageId: string;
  senderText: string;
  bodyText: string;
  receivedAt: string;
}

export interface SupplierOfferRevisionLine {
  unconfirmedTiers?: SupplierPriceSchedule['tiers'];
  priceSchedule?: SupplierPriceSchedule;
  id: string;
  inquiryLineId: string | null;
  lineNo: number;
  disposition: SupplierOfferLineDisposition;
  descriptionSnapshot: string;
  supplierProductCode: string | null;
  quotedQty: string | null;
  uom: string | null;
  unitPrice: string | null;
  currencyCode: string | null;
  leadTimeDays: number | null;
  moq: string | null;
  qtyMultiple: string | null;
  validUntil: string | null;
  alternativeProductId: string | null;
  supplierNote: string | null;
}

export interface SupplierOfferRevision {
  id: string;
  responseId: string;
  version: number;
  kind: SupplierOfferRevisionKind;
  status: SupplierOfferRevisionStatus;
  supersedesRevisionId: string | null;
  supplierReference: string | null;
  currencyCode: string | null;
  validUntil: string | null;
  leadTimeDays: number | null;
  paymentTerms: string | null;
  incoterm: string | null;
  notes: string | null;
  createdAt: string;
  lines: SupplierOfferRevisionLine[];
}

export interface SupplierOfferParse {
  id: string;
  inquiryId: string;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
  parseStatus: SupplierOfferParseStatus;
  parseFailure: string | null;
  createdAt: string;
  latestRevision: SupplierOfferRevision | null;
}

export interface SupplierOfferContextResult {
  thread: {
    id: string;
    companyId: string;
    companyName: string;
    subject: string;
    senderText: string;
  };
  inquiryCandidates: SupplierOfferInquiryCandidate[];
  sourcePreview: SupplierOfferSourcePreview[];
  parseHistory: SupplierOfferParse[];
}

export interface CreateSupplierOfferParseRequest {
  inquiryId: string;
}

export type UploadedSupplierResponseChannel = 'file' | 'whatsapp' | 'portal';

export interface CreateUploadedSupplierResponseRequest {
  sourceChannel: UploadedSupplierResponseChannel;
  sourceOccurredAt: string;
  sourceExternalId?: string | null;
  senderSnapshot: string;
  attestationNote: string;
}

export interface UploadedSupplierResponseResult {
  responseId: string;
  inquiryId: string;
  sourceChannel: UploadedSupplierResponseChannel;
  sourceOccurredAt: string;
  evidenceManifestHash: string;
  taskId: string;
  fileCount: number;
  parse: SupplierOfferParse;
  reviewed: ReviewSupplierOfferRevisionResult | null;
  replayed: boolean;
}

export type ManualSupplierResponseChannel = 'phone' | 'whatsapp' | 'manual';

export interface CreateManualSupplierResponseRequest {
  sourceChannel: ManualSupplierResponseChannel;
  sourceOccurredAt: string;
  sourceExternalId?: string | null;
  senderSnapshot: string;
  attestationNote: string;
  responseText: string;
  supplierReference?: string | null;
  currencyCode?: string | null;
  validUntil?: string | null;
  leadTimeDays?: number | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  notes?: string | null;
  lines: CorrectSupplierOfferRevisionLineRequest[];
}

export interface ManualSupplierResponseResult {
  responseId: string;
  inquiryId: string;
  sourceChannel: ManualSupplierResponseChannel;
  sourceOccurredAt: string;
  evidenceManifestHash: string;
  taskId: string;
  revision: SupplierOfferRevision;
  reviewed: ReviewSupplierOfferRevisionResult | null;
  replayed: boolean;
}

export interface CorrectSupplierOfferRevisionLineRequest {
  priceSchedule?: SupplierPriceSchedule | null;
  inquiryLineId: string | null;
  disposition: SupplierOfferLineDisposition;
  description: string;
  supplierProductCode?: string | null;
  quotedQty?: string | number | null;
  uom?: string | null;
  unitPrice?: string | number | null;
  currencyCode?: string | null;
  leadTimeDays?: number | null;
  moq?: string | number | null;
  qtyMultiple?: string | number | null;
  validUntil?: string | null;
  alternativeProductId?: string | null;
  supplierNote?: string | null;
}

/**
 * Corrections are full snapshots, not sparse mutations. The server creates a
 * new immutable revision and rejects a stale expectedVersion.
 */
export interface CorrectSupplierOfferRevisionRequest {
  expectedVersion: number;
  supplierReference?: string | null;
  currencyCode?: string | null;
  validUntil?: string | null;
  leadTimeDays?: number | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  notes?: string | null;
  lines: CorrectSupplierOfferRevisionLineRequest[];
}

export interface ReviewSupplierOfferRevisionResult {
  revision: SupplierOfferRevision;
  offer: {
    id: string;
    offerNo: string;
    status: 'reviewed';
    inquiryId: string;
    demandGroupId: string | null;
  };
}
