export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  activeCurrencies: string[];
  plan: string;
  onboardingCompleted: boolean;
  trialEndsAt: string;
  status: string;
  blockedAt: string | null;
  frozenAt: string | null;
  createdAt: string;
}

export interface RegisterRequest {
  companyName: string;
  country: string;
  locale: string;
  defaultCurrency: string;
  email: string;
  password: string;
  slug?: string;
}

export interface CreateTenantInput {
  name: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  slug: string;
}

export interface UpdateTenantRequest {
  name?: string;
  country?: string;
  defaultLocale?: string;
  defaultCurrency?: string;
  activeCurrencies?: string[];
  onboardingCompleted?: boolean;
}
