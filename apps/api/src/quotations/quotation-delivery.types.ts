export const QUOTATION_DELIVERY_LANGUAGES = ['en', 'ru', 'he'] as const;
export type QuotationDeliveryLanguage =
  (typeof QUOTATION_DELIVERY_LANGUAGES)[number];

export type QuotationDeliveryStatus =
  | 'sending'
  | 'sent'
  | 'failed_before_send'
  | 'outcome_unknown'
  | 'confirmed_not_delivered'
  | 'confirmed_delivered';

export interface CreateQuotationDeliveryRequest {
  revisionId: string;
  revisionNo: number;
  generatedDocumentId: string;
  recipientCandidateId: string;
  senderIdentityId: string;
  language: QuotationDeliveryLanguage;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
}

export interface ResolveQuotationDeliveryRequest {
  decision: 'confirmed_delivered' | 'confirmed_not_delivered';
  evidenceNote: string;
}

export interface QuotationDeliveryResult {
  deliveryId: string;
  quotationId: string;
  revisionId: string;
  revisionNo: number;
  generatedDocumentId: string;
  quotationStatus: string;
  deliveryState: string;
  status: QuotationDeliveryStatus;
  recipientEmail: string;
  senderFromEmail: string;
  providerMessageId: string | null;
  rfcMessageId: string;
  sentAt: string | null;
  replayed: boolean;
}

export interface QuotationDeliveryContext {
  quotation: {
    id: string;
    quotationNo: string;
    status: string;
    deliveryState: string;
    currentRevision: {
      revisionId: string;
      revisionNo: number;
      snapshotHash: string;
      approvalRequired: boolean;
      approvalValid: boolean;
    };
    customerCompanyId: string | null;
    customerCompanyName: string;
  };
  recipients: Array<{
    id: string;
    sourceType: 'contact' | 'channel';
    sourceId: string;
    email: string;
    displayName: string | null;
    isRecommended: boolean;
  }>;
  senderIdentities: Array<{
    id: string;
    provider: 'gmail' | 'microsoft' | 'smtp';
    fromEmail: string;
    displayName: string | null;
    ready: boolean;
    reason: string | null;
  }>;
  generatedDocuments: Array<{
    id: string;
    title: string;
    language: QuotationDeliveryLanguage;
    sourceRevisionId: string;
    sourceRevisionNo: number;
    artifactSha256: string;
    artifactSize: number;
    sendStatus: string;
  }>;
  deliveries: Array<{
    id: string;
    status: QuotationDeliveryStatus;
    revisionId: string;
    revisionNo: number;
    generatedDocumentId: string;
    recipientEmail: string;
    senderFromEmail: string;
    subjectSnapshot: string;
    rfcMessageId: string;
    providerMessageId: string | null;
    failureCode: string | null;
    failureDetail: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  draft: {
    language: QuotationDeliveryLanguage;
    subject: string;
    bodyText: string;
  };
  actions: {
    canSend: boolean;
    canLookupProvider: boolean;
    canResolveUnknown: boolean;
  };
  blockers: Array<{ code: string; message: string }>;
}

export interface QuotationDeliveryLookupResult {
  deliveryId: string;
  status: 'confirmed_delivered' | 'confirmed_not_delivered' | 'unknown';
  providerMessageId: string | null;
  checkedAt: string;
}
