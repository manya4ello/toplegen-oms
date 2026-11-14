import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { QuotationsList, type PortalQuotationListItem } from './quotations-list';

export const metadata = { title: 'Quotations | Toplegen Customer Portal' };

interface QuotationsResponse {
  items: PortalQuotationListItem[];
}

type PageProps = {
  searchParams?: Promise<{ status?: string }>;
};

export default async function PortalQuotationsPage({ searchParams }: PageProps) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const sp = (await searchParams) ?? {};

  let data: QuotationsResponse;
  try {
    data = await apiFetch<QuotationsResponse>('/portal/quotations', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <QuotationsList items={data.items} activeFilter={sp.status ?? 'all'} />;
}
