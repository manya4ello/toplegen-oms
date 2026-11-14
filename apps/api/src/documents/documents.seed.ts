import type { LinkedDocumentSummary } from './documents.types';

export const DEFAULT_DOCUMENTS: LinkedDocumentSummary[] = [
  {
    id: 'dc000001-0000-0000-0000-000000000001',
    entityType: 'rfq',
    entityId: 'ff100002-0000-0000-0000-000000000001',
    documentType: 'incoming_request',
    documentNo: 'DOC-RFQ-0001',
    title: 'Customer inquiry email thread export',
    status: 'received',
    fileCount: 2,
    updatedAt: '2026-04-01T09:20:00Z',
  },
  {
    id: 'dc000002-0000-0000-0000-000000000001',
    entityType: 'quotation',
    entityId: 'ff600002-0000-0000-0000-000000000001',
    documentType: 'quotation_pdf',
    documentNo: 'DOC-QT-0002',
    title: 'Quotation pack revision 2',
    status: 'issued',
    fileCount: 1,
    updatedAt: '2026-04-01T10:40:00Z',
  },
  {
    id: 'dc000003-0000-0000-0000-000000000001',
    entityType: 'sales_order',
    entityId: 'ffe00001-0000-0000-0000-000000000001',
    documentType: 'order_confirmation',
    documentNo: 'DOC-SO-0001',
    title: 'Sales order confirmation',
    status: 'issued',
    fileCount: 1,
    updatedAt: '2026-04-01T11:05:00Z',
  },
  {
    id: 'dc000004-0000-0000-0000-000000000001',
    entityType: 'shipment',
    entityId: 'ffc00001-0000-0000-0000-000000000001',
    documentType: 'shipping_set',
    documentNo: 'DOC-SHP-0001',
    title: 'Packing list and transport instructions',
    status: 'issued',
    fileCount: 3,
    updatedAt: '2026-04-03T12:10:00Z',
  },
  {
    id: 'dc000005-0000-0000-0000-000000000001',
    entityType: 'balance_entry',
    entityId: 'b1000003-0000-0000-0000-000000000001',
    documentType: 'supplier_statement',
    documentNo: 'DOC-BAL-0003',
    title: 'Supplier statement and payment confirmation pack',
    status: 'received',
    fileCount: 2,
    updatedAt: '2026-04-04T09:00:00Z',
  },
  {
    id: 'dc000006-0000-0000-0000-000000000001',
    entityType: 'balance_entry',
    entityId: 'b1000004-0000-0000-0000-000000000001',
    documentType: 'collection_evidence',
    documentNo: 'DOC-BAL-0004',
    title: 'Dealer payment advice and collection memo',
    status: 'received',
    fileCount: 2,
    updatedAt: '2026-04-04T09:10:00Z',
  },
];

export function cloneDefaultDocuments(): LinkedDocumentSummary[] {
  return structuredClone(DEFAULT_DOCUMENTS);
}
