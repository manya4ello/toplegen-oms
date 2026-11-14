export type ReturnStatus =
  | 'requested'
  | 'approved'
  | 'in_transit'
  | 'received'
  | 'credited'
  | 'rejected';

export type ReturnReason =
  | 'defect'
  | 'wrong_item'
  | 'quality'
  | 'customer_change_of_mind'
  | 'overshipment'
  | 'other';

export interface ReturnLine {
  id: string;
  productName: string;
  quantity: number;
  uom: string;
  unitPrice: string | null;
  reason: ReturnReason;
  notes: string | null;
}

export interface ReturnListItem {
  id: string;
  returnNo: string;
  status: ReturnStatus;
  customerCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string;
  linkedOrderId: string;
  totalAmount: string | null;
  currencyCode: string | null;
  linesCount: number;
  createdAt: string;
}

export interface ReturnWorkspace {
  returnRequest: ReturnListItem;
  lines: ReturnLine[];
  creditNote: {
    issued: boolean;
    amount: string | null;
    issuedAt: string | null;
  };
  timeline: Array<{ at: string; label: string; actor: string }>;
}

export interface CreateReturnRequest {
  linkedOrderId: string;
  linkedOrderNo: string;
  customerCompanyName: string;
  responsibleUser?: string;
  currencyCode?: string;
  notes?: string;
  lines: Array<{
    productName: string;
    quantity: number;
    uom: string;
    unitPrice?: string;
    reason: ReturnReason;
    notes?: string;
  }>;
}
