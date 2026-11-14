import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { RetentionPolicyTable, type Catalog } from './retention-policy-table';
import { retentionCopy } from './retention-copy';
export const metadata = { title: 'Data retention | Toplegen' };
export default async function RetentionPolicyPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale(), t = retentionCopy[locale];
  const headers = { Authorization: `Bearer ${token}` };
  let content;
  try {
    const [catalog, execution, identity] = await Promise.all([
      apiFetch<Catalog>('/retention-policy/catalog', { headers }),
      apiFetch<{ mode: string }>('/retention-policy/execution', { headers }),
      apiFetch<{ user: { id: string } }>('/users/me/workspace', { headers }),
    ]);
    if (!Array.isArray(catalog.categories) || !catalog.policyVersion || !identity.user.id) throw new Error('Invalid retention response');
    content = <RetentionPolicyTable catalog={catalog} initialMode={execution.mode} actorId={identity.user.id} locale={locale} />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login');
    content = <div role="alert" className="space-y-3 rounded-lg border border-[var(--border-1)] p-4"><p>{error instanceof ApiError && error.status === 403 ? t.denied : t.failed}</p><a href="/app/compliance/retention" className="underline focus-visible:outline-2">{t.retry}</a></div>;
  }
  return <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-w-0 min-h-screen bg-[var(--bg-canvas)] px-4 py-6 text-[var(--text-1)] sm:px-6"><section className="mx-auto min-w-0 max-w-6xl space-y-5"><header className="space-y-2"><h1 className="text-2xl font-semibold">{t.title}</h1><p className="max-w-prose text-sm">{t.intro}</p></header>{content}</section></main>;
}
