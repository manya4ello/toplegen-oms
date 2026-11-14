export const SUPPLIER_EVIDENCE_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const SUPPLIER_EVIDENCE_MAX_ARTIFACTS = 10;
export const SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
export const SUPPLIER_EVIDENCE_MAX_PDF_PAGES = 50;
export const SUPPLIER_EVIDENCE_MAX_IMAGE_PIXELS = 20_000_000;
export const SUPPLIER_EVIDENCE_MAX_TEXT_CHARS = 2_000_000;
export const SUPPLIER_EVIDENCE_MAX_PARSER_CHARS = 200_000;

export type SupplierEvidenceFormat =
  | 'pdf'
  | 'xlsx'
  | 'csv'
  | 'txt'
  | 'png'
  | 'jpeg'
  | 'webp';

export type SupplierEvidenceArtifactKind = 'email_attachment' | 'uploaded_file';

export interface SupplierEvidenceEnvelopeValidation {
  format: SupplierEvidenceFormat;
  detectedMimeType: string;
  byteSize: number;
  byteHash: string;
}

export interface SupplierEvidenceValidation extends SupplierEvidenceEnvelopeValidation {
  securityStatus: 'structurally_validated';
  pageCount?: number;
  image?: { width: number; height: number; pixels: number };
  manualReason?: 'PDF_ENCRYPTED' | 'PDF_PAGE_LIMIT_EXCEEDED';
}

export type SupplierEvidenceCaptureValidation =
  | SupplierEvidenceValidation
  | (SupplierEvidenceEnvelopeValidation & {
      securityStatus: 'quarantined';
    });

export interface LinkSupplierEvidenceInput {
  supplierInquiryId: string;
  responseId: string;
  attachmentId: string;
  ordinal: number;
  kind: 'uploaded_file';
  actorUserId: string;
  operationKey: string;
  provenance: Record<string, unknown>;
}

export interface SupplierEvidenceArtifactResult {
  artifactId: string;
  responseId: string;
  ordinal: number;
  replayed: boolean;
  validation: SupplierEvidenceCaptureValidation;
}

export interface LinkInboundEmailArtifactSetInput {
  supplierInquiryId: string;
  responseId: string;
  actorUserId: string;
  operationKey: string;
}

export interface SupplierEmailEvidenceArtifactSnapshot {
  artifactId: string;
  responseId: string;
  ordinal: number;
  kind: 'email_body' | 'email_attachment';
  attachmentId: string | null;
  providerAttachmentId: string | null;
  providerPartPath: string | null;
  fileName: string | null;
  declaredMimeType: string | null;
  detectedMimeType: string | null;
  byteSize: number | null;
  byteHash: string | null;
  contentId: string | null;
  disposition: string | null;
}

export interface SupplierEmailEvidenceArtifactSetResult {
  responseId: string;
  evidenceManifestHash: string;
  replayed: boolean;
  artifacts: SupplierEmailEvidenceArtifactSnapshot[];
}

export interface SupplierEmailParserEvidenceAttachment {
  artifactId: string;
  extractionId: string;
  ordinal: number;
  fileName: string | null;
  detectedMimeType: string | null;
  byteHash: string;
  text: string;
  textHash: string;
  extractionResultHash: string;
  extractorKind: string;
  extractorVersion: string;
  provider?: string;
  model?: string;
  providerResponseId?: string;
}

export interface SupplierEmailParserEvidenceBundle {
  sourceKind?: 'email' | 'manual_upload';
  responseId: string;
  evidenceManifestHash: string;
  bundleHash: string;
  subject: string;
  senderText: string;
  body: {
    artifactId: string;
    text: string;
    byteHash: string;
    textHash: string;
  };
  attachments: SupplierEmailParserEvidenceAttachment[];
}

/** Source-neutral alias retained alongside the email-era public name. */
export type SupplierParserEvidenceBundle = SupplierEmailParserEvidenceBundle;

export type PrepareEmailParserEvidenceOutcome =
  | {
      status: 'ready';
      bundle: SupplierEmailParserEvidenceBundle;
      replayedExtractions: boolean;
    }
  | {
      status: 'failed' | 'needs_manual' | 'in_progress';
      responseId: string;
      artifactId: string;
      failureCode: string;
      failureDetail: string;
      retryable: boolean;
      recoveryAction:
        | 'retry'
        | 'manual_transcription'
        | 'security_review'
        | 'wait';
    };

export interface PrepareEmailParserEvidenceInput {
  supplierInquiryId: string;
  responseId: string;
  actorUserId: string;
  operationKey: string;
}

export type PrepareUploadedParserEvidenceInput =
  PrepareEmailParserEvidenceInput;
export type PrepareUploadedParserEvidenceOutcome =
  PrepareEmailParserEvidenceOutcome;

export type SupplierEvidenceExtractionStatus =
  | 'succeeded'
  | 'failed'
  | 'needs_manual'
  | 'in_progress';

export interface SupplierEvidenceExtractionOutcome {
  status: SupplierEvidenceExtractionStatus;
  extractionId?: string;
  artifactId: string;
  inputHash?: string;
  resultHash?: string;
  method?: string;
  extractorVersion?: string;
  text?: string;
  textHash?: string;
  provider?: string;
  model?: string;
  providerResponseId?: string;
  pageMetadata?: Record<string, unknown>;
  segmentMetadata?: Record<string, unknown>;
  failureCode?: string;
  failureDetail?: string;
  retryable: boolean;
  recoveryAction?:
    | 'retry'
    | 'manual_transcription'
    | 'security_review'
    | 'wait';
  replayed: boolean;
}

export interface ExtractSupplierEvidenceInput {
  supplierInquiryId: string;
  responseId: string;
  artifactId: string;
  actorUserId: string;
  operationKey: string;
}

export interface SupplierOcrRequest {
  buffer: Buffer;
  fileName: string;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  inputHash: string;
}

export type SupplierOcrOutcome =
  | {
      status: 'succeeded';
      provider: 'openai';
      model: string;
      responseId: string;
      text: string;
    }
  | {
      status: 'needs_manual';
      failureCode: string;
      failureDetail: string;
    }
  | {
      status: 'failed';
      failureCode: string;
      failureDetail: string;
      retryable: boolean;
    };
