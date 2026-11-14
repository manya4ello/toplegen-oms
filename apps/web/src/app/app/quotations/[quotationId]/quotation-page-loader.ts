import { ApiError, apiFetch } from '@/lib/api';
import type {
  AlertListItem,
  GeneratedDocumentSummary,
  LinkedDocumentSummary,
  QuotationDeliveryContext,
  QuotationPricingPreview,
  QuotationWorkspace,
} from '@/lib/domain';
import type { SessionUser } from '@/lib/session';

export interface QuotationDocumentsResponse {
  items: LinkedDocumentSummary[];
}

export interface QuotationAlertsResponse {
  items: AlertListItem[];
}

export interface QuotationGeneratedDocumentsResponse {
  items: GeneratedDocumentSummary[];
}

export interface QuotationPageData {
  workspace: QuotationWorkspace;
  documents: QuotationDocumentsResponse;
  alerts: QuotationAlertsResponse;
  pricingPreview: QuotationPricingPreview;
  generatedDocuments: QuotationGeneratedDocumentsResponse;
  deliveryContext: QuotationDeliveryContext;
  currentUser: SessionUser;
}

export type QuotationPageLoadResult =
  | { kind: 'not_found' }
  | ({ kind: 'loaded' } & QuotationPageData);

export type QuotationPageFetcher = <T>(
  path: string,
  init?: RequestInit,
) => Promise<T>;

export async function loadQuotationPageData(
  quotationId: string,
  token: string,
  fetcher: QuotationPageFetcher = apiFetch,
): Promise<QuotationPageLoadResult> {
  const headers = { Authorization: `Bearer ${token}` };
  let workspace: QuotationWorkspace;
  try {
    workspace = await fetcher<QuotationWorkspace>(
      `/quotations/${quotationId}/workspace`,
      { headers },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { kind: 'not_found' };
    }
    throw error;
  }

  const [documents, alerts, pricingPreview, generatedDocuments, deliveryContext, userResult] =
    await Promise.all([
      fetcher<QuotationDocumentsResponse>(
        `/documents/entity/quotation/${quotationId}`,
        { headers },
      ),
      fetcher<QuotationAlertsResponse>(`/alerts/entity/quotation/${quotationId}`, {
        headers,
      }),
      fetcher<QuotationPricingPreview>(
        `/quotations/${quotationId}/pricing-preview`,
        { headers },
      ),
      fetcher<QuotationGeneratedDocumentsResponse>(
        `/document-generation/entity/quotation/${quotationId}`,
        { headers },
      ),
      fetcher<QuotationDeliveryContext>(
        `/quotations/${quotationId}/delivery-context`,
        { headers },
      ),
      fetcher<{ user: SessionUser }>('/users/me/workspace', { headers }),
    ]);

  return {
    kind: 'loaded',
    workspace,
    documents,
    alerts,
    pricingPreview,
    generatedDocuments,
    deliveryContext,
    currentUser: userResult.user,
  };
}
