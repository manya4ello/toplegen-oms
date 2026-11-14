export type DocumentType = 'quotation' | 'specification' | 'invoice' | 'sales_order' | 'shipment' | 'cmr' | 'packing_list' | 'consignment_note' | 'bill_of_lading' | 'air_waybill' | 'certificate_of_origin' | 'technical_description';
export type DocumentLanguage = 'ru' | 'en' | 'he';
export type DocumentLanguageSource = 'counterparty' | 'contact' | 'tenant_default' | 'user_selected';
export type SendStatus = 'created' | 'sent';

export interface LegalSnapshot {
  generatedAt: string;
  documentLanguage: string;
  languageSource: string;
  ourCompany: {
    name: string;
    taxId: string;
    address: string;
    email: string;
  };
  counterparty?: {
    legalName: string;
    legalNameLatin?: string;
    taxId?: string;
    countryCode?: string;
    incorporationCountry?: string;
  };
  documentType: string;
  entityId: string;
  generatedByUserId: string;
  generatedByLogin: string;
  sourceRevisionSnapshotHash?: string;
}

export interface DocumentRenderLine {
  description: string;
  quantity: string;
  uom: string;
  unitPrice?: string;
  lineTotal?: string;
}

export type DocumentRenderLayoutRow =
  | {
      type: 'section' | 'note';
      id: string;
      text: string;
    }
  | ({
      type: 'product';
      lineNo: number;
    } & DocumentRenderLine);

export interface DocumentRenderSnapshot {
  language: DocumentLanguage;
  documentType: DocumentType;
  referenceNo: string;
  revisionNo?: number;
  version: number;
  generatedAt: string;
  ourCompany: {
    name: string;
    address: string;
    phone: string;
    email: string;
    taxId: string;
  };
  counterpartyName: string | null;
  currencyCode?: string;
  validUntil?: string;
  incoterm?: string;
  paymentTerms?: string;
  details?: Array<{ label: string; value: string }>;
  subtotal?: string;
  totalAmount?: string;
  notes?: string;
  sourceRevisionSnapshotHash?: string;
  lines: DocumentRenderLine[];
  layoutRows?: DocumentRenderLayoutRow[];
}

export interface GeneratedDocument {
  id: string;
  entityType: string;
  entityId: string;
  documentType: DocumentType;
  language: DocumentLanguage;
  version: number;
  title: string;
  htmlContent: string;
  sendStatus: SendStatus;
  sentAt: string | null;
  createdByLogin: string;
  documentLanguageSource: DocumentLanguageSource;
  createdAt: string;
  legalSnapshotJson?: LegalSnapshot;
  sourceRevisionId: string | null;
  sourceRevisionNo: number | null;
  artifactSha256: string | null;
  artifactSize: number | null;
}

export interface GeneratedDocumentSummary {
  id: string;
  entityType: string;
  entityId: string;
  documentType: DocumentType;
  language: DocumentLanguage;
  version: number;
  title: string;
  sendStatus: SendStatus;
  sentAt: string | null;
  createdByLogin: string;
  documentLanguageSource: DocumentLanguageSource;
  createdAt: string;
  legalSnapshotJson?: LegalSnapshot;
  sourceRevisionId: string | null;
  sourceRevisionNo: number | null;
  artifactSha256: string | null;
  artifactSize: number | null;
}

export interface DocumentTemplate {
  id: string;
  documentType: DocumentType;
  language: DocumentLanguage;
  name: string;
  htmlContent: string;
  isDefault: boolean;
  updatedAt: string;
}

export interface GenerateDocumentRequest {
  documentType: DocumentType;
  language?: DocumentLanguage;
}

export interface UpdateTemplateRequest {
  name?: string;
  htmlContent: string;
}

export interface MarkSentRequest {
  sentAt?: string;
}
