export type AttachmentEntityType =
  | 'rfq'
  | 'quotation'
  | 'sales_order'
  | 'purchase_order'
  | 'direct_trade_record'
  | 'shipment'
  | 'claim'
  | 'return'
  | 'company'
  | 'product'
  | 'activity'
  | 'contract'
  /** Internal inbound-email evidence parent; client uploads remain disabled. */
  | 'sales_intake_message'
  | 'proc_supplier_response';

export type AttachmentCategory =
  | 'specification'
  | 'signed_document'
  | 'photo'
  | 'certificate'
  | 'invoice'
  | 'insurance'
  | 'customs'
  | 'correspondence'
  | 'other';

export interface AttachmentRecord {
  id: string;
  entityType: AttachmentEntityType;
  entityId: string;
  entityLabel: string | null;
  fileName: string;
  fileSize: number;
  mimeType: string;
  category: AttachmentCategory;
  notes: string | null;
  uploadedBy: string;
  uploadedByUserId: string;
  uploadedAt: string;
  storageKey: string | null;
}

export interface AttachmentListResponse {
  items: AttachmentRecord[];
  totalCount: number;
}

export interface UploadAttachmentRequest {
  entityType: Exclude<
    AttachmentEntityType,
    'proc_supplier_response' | 'sales_intake_message'
  >;
  entityId: string;
  entityLabel?: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  category?: AttachmentCategory;
  notes?: string;
  // NOTE: storageKey is intentionally NOT accepted from clients. The on-disk
  // path is always generated server-side by uploadBinary(). Accepting a
  // client-supplied path was an arbitrary-file-read hole (BUG-129).
}

/** Internal, verified binary view used by immutable evidence workflows. */
export interface VerifiedAttachmentBinary {
  attachmentId: string;
  tenantId: string;
  entityType: string;
  entityId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  contentHash: string;
  uploadedByUserId: string;
  buffer: Buffer;
}

export interface IntakeExpectedBinary {
  fileName: string;
  mimeType: string;
  fileSize: number;
  contentHash: string;
}

export interface VerifiedInboundIntakeSource {
  binary: VerifiedAttachmentBinary;
  provenance: {
    attachmentId: string;
    manifestId: string;
    threadId: string;
    messageId: string;
    provider: string;
    connectorId: string;
    providerMessageId: string;
    providerAttachmentId: string | null;
    providerPartPath: string;
    rfcMessageId: string | null;
  };
}
