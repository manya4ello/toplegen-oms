export interface CompanyListItem {
  id: string;
  legalName: string;
  displayName: string;
  countryCode: string;
  taxId: string;
  isActive: boolean;
  roles: string[];
  manager: string;
  managerUserId: string | null;
  city: string;
}

export interface CompanyContact {
  id: string;
  companyId: string;
  fullName: string;
  email: string;
  phone: string;
  positionTitle: string;
  isPrimary: boolean;
}

export type CompanyAddress = {
  addressType: string;
  line1: string;
  line2?: string;
  city: string;
  postalCode?: string;
  countryCode: string;
};

export interface CompanyWorkspace {
  company: CompanyListItem & {
    notes: string;
    creditLimit: string | number | null;
    creditLimitCurrency: string | null;
    defaultPaymentTerms: string | null;
    defaultIncoterm: string | null;
    communicationLanguage?: string;
    bankAccounts: Array<{
      bankName: string;
      accountName: string;
      currencyCode: string;
      iban: string;
    }>;
    addresses: CompanyAddress[];
  };
  contacts: CompanyContact[];
  salesContext: {
    activeRfqs: number;
    openQuotations: number;
    openSalesOrders: number;
  };
  procurementContext: {
    supplierOffersPending: number;
    activePurchaseOrders: number;
  };
  balances: {
    receivables: string;
    payables: string;
  };
}

/**
 * Workspace shape returned by the companies.read endpoint. Business metrics
 * are optional because their visibility depends on the caller's separate
 * domain read permissions; absent values must not be mistaken for zero.
 */
export type CompanyWorkspaceView = Omit<
  CompanyWorkspace,
  'salesContext' | 'procurementContext' | 'balances'
> & {
  salesContext: Partial<CompanyWorkspace['salesContext']>;
  procurementContext: Partial<CompanyWorkspace['procurementContext']>;
  balances: Partial<CompanyWorkspace['balances']>;
};

export interface UpsertCompanyRequest {
  legalName: string;
  displayName: string;
  countryCode: string;
  taxId: string;
  manager: string;
  managerUserId?: string | null;
  city: string;
  notes?: string;
  addresses?: CompanyAddress[];
  roles: string[];
  isActive: boolean;
  creditLimit?: string | null;
  creditLimitCurrency?: string | null;
  defaultPaymentTerms?: string | null;
  defaultIncoterm?: string | null;
}

/** PATCH preserves omitted fields; numeric credit limits retain runtime compatibility. */
export type UpdateCompanyRequest = Omit<Partial<UpsertCompanyRequest>, 'creditLimit'> & {
  creditLimit?: string | number | null;
};

export interface UpsertCompanyContactRequest {
  fullName: string;
  email: string;
  phone: string;
  positionTitle: string;
  isPrimary: boolean;
}
