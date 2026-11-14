export type EntityResolutionStatus = 'exact' | 'ambiguous' | 'not_found';

export interface EntityResolutionCandidate {
  id: string;
  type: 'company' | 'contact' | 'product';
  label: string;
  secondaryLabel?: string | null;
  relevance: number;
  reason: string;
  href?: string;
  /** Phone lookup only: where the number was found on this company. */
  matchedVia?: PhoneMatch[];
}

export interface PhoneMatch {
  source: 'contact_phone' | 'contact_mobile' | 'whatsapp_channel';
  contactId?: string;
  contactName?: string;
}

export interface EntityResolutionResponse {
  status: EntityResolutionStatus;
  code:
    | 'COMPANY_RESOLVED'
    | 'COMPANY_NOT_FOUND'
    | 'CONTACT_RESOLVED'
    | 'CONTACT_NOT_FOUND'
    | 'PRODUCT_RESOLVED'
    | 'PRODUCT_NOT_FOUND'
    | 'PHONE_RESOLVED'
    | 'PHONE_NOT_FOUND'
    | 'PHONE_INVALID'
    | 'AMBIGUOUS_MATCH';
  message: string;
  entityType: 'company' | 'contact' | 'product';
  query: Record<string, string | undefined>;
  resolved: EntityResolutionCandidate | null;
  candidates: EntityResolutionCandidate[];
  suggestedActions: string[];
}

export interface ResolveCompanyRequest {
  name?: string;
  email?: string;
  taxId?: string;
}

export interface ResolveContactRequest {
  companyId: string;
  name?: string;
  email?: string;
}

export interface ResolvePhoneRequest {
  phone: string;
}

export interface ResolveProductRequest {
  query?: string;
  sku?: string;
  manufacturerPartNo?: string;
}
