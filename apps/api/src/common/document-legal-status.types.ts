export type DocumentLegalStatus = 'draft' | 'issued' | 'sent' | 'accepted' | 'superseded';
export type DocumentAcceptanceMethod = 'email_reply' | 'portal_click' | 'signed_document' | 'verbal_confirmed';

export interface DocumentLegalStatusInfo {
  documentStatusLegal: DocumentLegalStatus;
  documentIssuedAt?: string;
  documentSentAt?: string;
  documentAcceptedAt?: string;
  documentAcceptedBy?: string;
  documentAcceptanceMethod?: DocumentAcceptanceMethod;
}

export interface UpdateDocumentLegalStatusDto {
  documentStatusLegal: DocumentLegalStatus;
  documentAcceptedBy?: string;
  documentAcceptanceMethod?: DocumentAcceptanceMethod;
  // timestamps are auto-set by the service based on the new status
}
