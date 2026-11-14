export type IntegrationProvider = 'icount' | 'quickbooks';

export interface QuickBooksAccountMapping {
  salesRevenue: string;
  accountsReceivable: string;
  costOfGoods: string;
  freightLandedCost: string;
  accountsPayable: string;
  customerDeposits: string;
}

export const QB_ACCOUNT_FIELDS = [
  'salesRevenue',
  'accountsReceivable',
  'costOfGoods',
  'freightLandedCost',
  'accountsPayable',
  'customerDeposits',
] as const;

export type QbAccountField = typeof QB_ACCOUNT_FIELDS[number];

export type ICountRawCredentials = import('../icount/icount.types').ICountCredentials;

export interface IntegrationConfigDto {
  id: string;
  tenantId: string;
  provider: IntegrationProvider;
  isActive: boolean;
  lastSyncAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  /** credentials omitted — never returned to client */
}

export interface UpsertIntegrationConfigRequest {
  provider: IntegrationProvider;
  credentials: ICountRawCredentials;
  isActive?: boolean;
}

export interface TestConnectionResponse {
  ok: boolean;
  message: string;
  /** Server-set timestamp, ISO. Lets the UI show a visibly fresh "Last tested" line on every click. */
  testedAt: string;
}
