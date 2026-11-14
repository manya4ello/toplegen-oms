export type LegalDocType = 'terms' | 'privacy' | 'dpa';

export interface LegalDocVersionDto {
  id: string;
  docType: LegalDocType;
  version: string;
  contentHash: string;
  effectiveAt: string;
  createdAt: string;
}

/** Body the client sends when recording acceptance — only versionId is consumed from the request body. */
export interface RecordAcceptanceBodyDto {
  versionId: string;
}

/** Internal DTO passed to the service — ip and userAgent come from the request, not the client body. */
export interface RecordAcceptanceDto {
  versionId: string;
  ip: string;
  userAgent: string;
}

export interface AcceptanceRecordDto {
  id: string;
  versionId: string;
  tenantId: string;
  userId: string;
  ip: string;
  userAgent: string;
  acceptedAt: string;
  docType: LegalDocType;
  version: string;
}

export interface CreateLegalDocVersionDto {
  docType: LegalDocType;
  version: string;
  contentHash: string;
  effectiveAt: string; // ISO date string
}
