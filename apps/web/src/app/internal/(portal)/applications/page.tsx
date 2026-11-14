// FEAT-094 — internal Applications list (Brief 6).
// Server fetches; client wrapper renders DataTable + tabs + Approve/Reject modals.

import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { ApplicationsList } from './applications-list';

export async function generateMetadata() {
  return { title: 'Applications | Toplegen Internal' };
}

interface ApplicationItem {
  id: string;
  email: string;
  companyName: string;
  country: string;
  locale: string;
  status: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectReason: string | null;
  tenantId: string | null;
  createdAt: string;
}

export default async function InternalApplicationsPage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const data = await apiFetch<{ items: ApplicationItem[] }>('/admin/applications', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const applications = data.items ?? [];

  const pendingCount = applications.filter((a) => a.status === 'pending').length;

  return <ApplicationsList applications={applications} pendingCount={pendingCount} />;
}
