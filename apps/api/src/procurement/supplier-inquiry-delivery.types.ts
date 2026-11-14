import type {
  CreateManualSupplierResponseRequest,
  ManualSupplierResponseResult,
  UploadedSupplierResponseResult,
} from '../inbox/inbox-supplier-offer.types';

export const SUPPLIER_INQUIRY_DELIVERY_LANGUAGES = ['en', 'ru', 'he'] as const;
export type SupplierInquiryDeliveryLanguage =
  (typeof SUPPLIER_INQUIRY_DELIVERY_LANGUAGES)[number];

export type SupplierInquiryDeliveryStatus =
  | 'reserved'
  | 'sending'
  | 'sent'
  | 'failed_before_send'
  | 'outcome_unknown'
  | 'confirmed_not_delivered'
  | 'confirmed_delivered';

export interface SupplierInquiryDeliveryRecipient {
  id: string;
  sourceType: 'channel' | 'contact';
  sourceId: string;
  email: string;
  displayName: string | null;
  isRecommended: boolean;
}

export interface CreateSupplierInquiryDeliveryRequest {
  expectedVersion: string;
  recipientCandidateId: string;
  senderIdentityId: string;
  language: SupplierInquiryDeliveryLanguage;
  note?: string;
  retryOfDeliveryId?: string;
  confirmDuplicateRisk?: boolean;
}

export interface ResolveSupplierInquiryDeliveryRequest {
  decision: 'confirmed_delivered' | 'confirmed_not_delivered';
  evidenceNote: string;
}

export interface SupplierInquiryDeliveryResult {
  deliveryId: string;
  inquiryId: string;
  inquiryStatus: string;
  deliveryState: string;
  status: SupplierInquiryDeliveryStatus;
  providerMessageId: string | null;
  rfcMessageId: string;
  sentAt: string | null;
  replayed: boolean;
}

export type SupplierInquiryResponseRecovery =
  | {
      kind: 'manual';
      draft: CreateManualSupplierResponseRequest;
      capture: ManualSupplierResponseResult;
    }
  | {
      kind: 'uploaded';
      draft: {
        sourceChannel: 'file' | 'whatsapp' | 'portal';
        sourceOccurredAt: string;
        sourceExternalId: string | null;
        senderSnapshot: string;
        attestationNote: string;
        files: Array<{
          name: string;
          size: number;
          type: string;
          lastModified: number;
        }>;
      };
      capture: UploadedSupplierResponseResult;
    };

export interface SupplierInquiryDeliveryContext {
  inquiry: {
    id: string;
    inquiryNo: string;
    status: string;
    deliveryState: string;
    supplierCompanyId: string;
    supplierCompanyName: string;
    sourceType: 'rfq' | 'sales_order';
    sourceRfqId: string | null;
    sourceRfqNo: string | null;
    sourceSalesOrderId: string | null;
    sourceSalesOrderNo: string | null;
    sourceReferenceNo: string;
    deadlineAt: string | null;
    updatedAt: string;
    lines: Array<{
      id: string;
      lineNo: number;
      requestedText: string;
      quantity: number;
      uom: string;
      requestedDueDate: string | null;
      supplierProductCode: string | null;
    }>;
  };
  recipients: SupplierInquiryDeliveryRecipient[];
  senderIdentities: Array<{
    id: string;
    kind: 'gmail' | 'microsoft' | 'smtp';
    fromEmail: string;
    displayName: string | null;
    ready: boolean;
    reason: string | null;
  }>;
  languages: SupplierInquiryDeliveryLanguage[];
  defaultLanguage: SupplierInquiryDeliveryLanguage;
  preview: {
    language: SupplierInquiryDeliveryLanguage;
    templateVersion: string;
    subject: string;
    bodyText: string;
    bodyHtml: string;
  };
  deliveries: Array<{
    id: string;
    revision: number;
    status: SupplierInquiryDeliveryStatus;
    provider: string;
    senderFromEmail: string;
    recipientEmail: string;
    subjectSnapshot: string;
    providerMessageId: string | null;
    rfcMessageId: string;
    failureCode: string | null;
    failureDetail: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  latestResponse: SupplierInquiryResponseRecovery | null;
  actions: { canSend: boolean; canResolveUnknown: boolean };
  blockers: Array<{ code: string; message: string }>;
}
