import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import { QuotationDetail, type PortalQuotationDetailData } from './quotation-detail';

export const metadata = { title: 'Quotation | Toplegen Customer Portal' };

export default async function PortalQuotationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  const { id } = await params;
  let quotation: PortalQuotationDetailData;
  try {
    quotation = await apiFetch<PortalQuotationDetailData>(`/portal/quotations/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <QuotationDetail quotation={quotation} />;
}
