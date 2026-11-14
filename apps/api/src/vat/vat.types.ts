export interface VatRuleDto {
  id: string;
  countryCode: string;
  ruleType: 'standard' | 'reduced' | 'zero';
  rate: number;
  label: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface UpsertVatRuleDto {
  id?: string;
  countryCode: string;
  ruleType: 'standard' | 'reduced' | 'zero';
  rate: number;
  label: string;
  isDefault?: boolean;
}

export interface VatCalculation {
  net: number;
  vat: number;
  gross: number;
}

export type VatRecoveryStatus =
  | 'calculated'
  | 'claimable'
  | 'submitted'
  | 'confirmed'
  | 'expected'
  | 'received'
  | 'unavailable';

export interface UpsertVatRecoveryDto {
  sourceFiscalDocumentId: string;
  sourcePurchaseOrderId?: string;
  status: VatRecoveryStatus;
  sourceFreshAt?: string;
  unavailableReason?: string;
  expectedAt?: string;
  evidence?: Record<string, unknown>;
  expectedRevision?: number;
}
