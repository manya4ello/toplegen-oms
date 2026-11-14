export interface LinkedDocumentSummary {
  id: string;
  entityType: string;
  entityId: string;
  documentType: string;
  documentNo: string;
  title: string;
  status: 'draft' | 'issued' | 'received';
  fileCount: number;
  updatedAt: string;
}

export interface UpdateDocumentStatusRequest {
  status: LinkedDocumentSummary['status'];
  title?: string;
  fileCount?: number;
}
