export type ClaimStatus = 'open' | 'under_review' | 'accepted' | 'rejected' | 'resolved';
export type ClaimType = 'from_customer' | 'to_supplier';
export type ClaimCauseType =
  | 'defect'
  | 'short_delivery'
  | 'wrong_item'
  | 'quality'
  | 'delay'
  | 'other';

export type ClaimResolutionType =
  | 'credit_note'
  | 'replacement'
  | 'full_refund'
  | 'partial_credit'
  | 'rejection';

export interface ClaimItemRecord {
  id: string;
  lineNo: number;
  productId: string | null;
  productName: string;
  quantity: number;
  uomCode: string;
  unitPrice: string | null;
  currencyCode: string | null;
  notes: string | null;
}

export interface ClaimDetail {
  id: string;
  claimNo: string;
  status: ClaimStatus;
  claimType: ClaimType;
  causeType: ClaimCauseType;
  clientCompanyId: string | null;
  clientCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string | null;
  linkedOrderId: string | null;
  linkedShipmentNo: string | null;
  linkedShipmentId: string | null;
  claimAmount: string | null;
  currencyCode: string | null;
  dueAt: string | null;
  compensationNote: string | null;
  replacementShipmentId: string | null;
  replacementShipmentNo: string | null;
  resolutionType: ClaimResolutionType | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  isOverdue: boolean;
  nextAction: string;
}

export interface ClaimListItem {
  id: string;
  claimNo: string;
  status: ClaimStatus;
  claimType: ClaimType;
  causeType: ClaimCauseType;
  clientCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string | null;
  claimAmount: string | null;
  currencyCode: string | null;
  dueAt: string | null;
  createdAt: string;
  isOverdue: boolean;
  itemsCount: number;
}

export interface ClaimWorkspace {
  claim: ClaimDetail;
  items: ClaimItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string }>;
}

export interface ClaimsWorkspace {
  summary: {
    open: number;
    underReview: number;
    overdue: number;
    total: number;
  };
  items: ClaimListItem[];
}

export interface CreateClaimRequest {
  claimType: ClaimType;
  causeType: ClaimCauseType;
  clientCompanyId?: string;
  clientCompanyName: string;
  responsibleUser: string;
  linkedOrderNo?: string;
  linkedOrderId?: string;
  linkedShipmentNo?: string;
  linkedShipmentId?: string;
  claimAmount?: string;
  currencyCode?: string;
  dueAt?: string;
  notes?: string;
  items: Array<{
    productId?: string;
    productName: string;
    quantity: number;
    uomCode: string;
    unitPrice?: string;
    currencyCode?: string;
    notes?: string;
  }>;
}

export interface ReviewClaimRequest {
  note?: string;
  expectedUpdatedAt?: string;
}

export interface ResolveClaimRequest {
  decision: 'accepted' | 'rejected' | 'resolved';
  resolutionType?: ClaimResolutionType;
  resolutionNote?: string;
  compensationNote?: string;
  postInventoryReturn?: boolean;
  expectedUpdatedAt?: string;
}

export interface CloseClaimRequest {
  replacementShipmentId?: string;
  replacementShipmentNo?: string;
  resolutionNote?: string;
  expectedUpdatedAt?: string;
}
