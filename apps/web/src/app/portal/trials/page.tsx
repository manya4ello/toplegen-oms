import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getPortalSessionToken } from '@/lib/session';
import type { PortalTrial } from '@/lib/domain';
import { TrialsList } from './trials-list';

export const metadata = { title: 'Trials | Toplegen Customer Portal' };

export default async function PortalTrialsPage() {
  const token = await getPortalSessionToken();
  if (!token) redirect('/portal/login');
  const result = await apiFetch<{ items: PortalTrial[] }>('/portal/trials', { headers: { Authorization: `Bearer ${token}` } });
  return <TrialsList items={result.items} />;
}
