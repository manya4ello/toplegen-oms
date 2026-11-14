export type TaxEventReason =
  | 'shipped'       // goods handed over — tax invoice
  | 'paid'          // payment received — receipt
  | 'shipped_paid'  // both at same time — tax invoice + receipt (חשבונית מס קבלה)
  | 'proforma';     // pre-delivery estimate

export interface CreateTaxDocumentRequest {
  orderId: string;
  reason: TaxEventReason;
  /** optional override — if not provided, derived from order */
  notes?: string;
}

export interface CreateTaxDocumentResult {
  fiscalDocumentId: string;
  docNo: string;
  docType: string;
  externalId: string;
  pdfUrl?: string | null;
  totalAmount: number;
  currencyCode: string;
}
