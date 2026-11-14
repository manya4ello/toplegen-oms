import type { EvidencedExtractedItem } from './inbox-extraction-evidence';

/** Additive to the existing persisted/wire candidate and three-status fields. */
export interface ProductMatchCandidate {
  id: string;
  internalCode: string | null;
  defaultName: string;
  manufacturerPartNumber: string | null;
  brandName: string | null;
  manufacturerName: string | null;
  score: number;
  matchedBy: string[];
  description: string | null;
  matchKind: 'exact' | 'fuzzy';
  matchConfidence: number;
  retrievalSimilarity: number;
  brandSimilarity: number | null;
}

export interface ProductMatching {
  schemaVersion: 1;
  outcome: 'evaluated' | 'unknown' | 'suppressed';
  method: 'exact' | 'fuzzy' | null;
  coverage: 'complete_exact' | 'bounded_token_search' | 'incomplete' | 'none';
  reason: string | null;
  retrievedRows: number;
  truncated: boolean;
  matchConfidence: number | null;
  policyRevision: number;
  policyHash: string;
  confidenceThreshold: number;
  patternsHash: string;
}

export interface MatchedInboxItem extends EvidencedExtractedItem {
  matchStatus: 'matched' | 'ambiguous' | 'not_found';
  matchedProductId: string | null;
  matchCandidates: ProductMatchCandidate[];
  matchCandidatesTruncated: boolean;
  matching: ProductMatching;
}

export interface SenderCandidate {
  companyId: string;
  companyDisplayName: string;
  contactId: string | null;
  contactName: string | null;
  email: string | null;
  matchedBy: Array<
    'contact_email' | 'company_email' | 'contact_domain' | 'company_domain'
  >;
}

export type SenderMatchingReceipt = {
  schemaVersion: 1;
  senderHash: string;
} & (
  | { status: 'not_evaluated'; reason: 'companies_permission_required' }
  | {
      status: 'matched' | 'ambiguous' | 'not_found' | 'unknown';
      reason: string | null;
      method: 'exact' | 'domain' | null;
      candidates: SenderCandidate[];
      truncated: boolean;
      retrievedRows: number;
    }
);
