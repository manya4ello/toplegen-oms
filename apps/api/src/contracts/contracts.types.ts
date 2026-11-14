export type ContractKind = 'sales' | 'purchase';

export type ContractStatus = 'draft' | 'active' | 'closed' | 'voided';

/** Fields shared by create and edit — validated the same way in both (U2). */
export interface ContractEditableFields {
  number: string;
  kind: ContractKind;
  signedOn?: string;
  validFrom?: string;
  validUntil?: string;
  ceilingAmount?: number;
  currencyCode?: string;
  notes?: string;
}

export interface CreateContractRequest extends ContractEditableFields {
  companyId: string;
  /** Starting status; only 'draft' or 'active' is accepted. Defaults to 'active'. */
  status?: ContractStatus;
}

/** PATCH /contracts/:id re-validates the same fields as create (U2). */
export type UpdateContractRequest = ContractEditableFields;

export interface ChangeContractStatusRequest {
  status: ContractStatus;
}

export interface VoidContractRequest {
  reason: string;
}

export interface ContractItem {
  id: string;
  companyId: string;
  companyName: string;
  contractNo: string;
  number: string;
  kind: ContractKind;
  status: ContractStatus;
  signedOn: string | null;
  validFrom: string | null;
  validUntil: string | null;
  ceilingAmount: string | null;
  currencyCode: string | null;
  notes: string | null;
  /** Computed: status is 'active' and validUntil is before today (D3). */
  isExpired: boolean;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  voidedAt: string | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}
