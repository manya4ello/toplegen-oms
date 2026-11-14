import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalDocument } from '@/lib/domain';
import { DocumentsList } from './documents-list';

export const metadata = { title: 'Documents | Toplegen Customer Portal' };

interface DocumentsResponse {
  items: PortalDocument[];
}

export default async function PortalDocumentsPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');

  let documents: DocumentsResponse;
  try {
    documents = await apiFetch<DocumentsResponse>('/portal/documents', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return <DocumentsList items={documents.items} />;
}
