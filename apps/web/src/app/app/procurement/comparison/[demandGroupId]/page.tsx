import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import type { ComparisonMatrix } from '@/lib/domain';
import { ComparisonMatrix as ComparisonMatrixGrid } from './comparison-matrix';
import { Pill } from '@/components/pill';
import { getServerLocale } from '@/lib/server-locale';
import { DemandGroupSourcingPanel } from './demand-group-sourcing-panel';

export const metadata = { title: 'Comparison · Procurement | Toplegen' };

interface PageProps {
  params: Promise<{ demandGroupId: string }>;
}

export default async function ComparisonPage({ params }: PageProps) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { demandGroupId } = await params;

  let matrix: ComparisonMatrix;
  try {
    matrix = await apiFetch<ComparisonMatrix>(
      `/procurement/comparison/${demandGroupId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const { user: { permissions } } = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const { t, locale } = await getServerLocale();

  const { demandGroup, items, suppliers } = matrix;

  return (
    <main
      className="min-h-screen px-6 py-6"
      style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}
    >
      <section className="mx-auto flex max-w-[1600px] flex-col gap-5">
        {/* Header */}
        <header className="flex flex-col gap-2">
          <nav style={{ fontSize: 11, color: 'var(--text-3)', display: 'flex', gap: 8 }}>
            <Link href="/app/procurement" style={{ color: 'inherit', textDecoration: 'none' }}>
              Procurement
            </Link>
            <span>/</span>
            <span>Comparison</span>
          </nav>
          <p
            className="font-mono text-[10px] uppercase tracking-[0.22em]"
            style={{ color: 'var(--text-3)' }}
          >
            Demand group · {demandGroup.id.slice(0, 8)}
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">
            {demandGroup.label}
          </h1>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>
            <Pill
              tone={
                demandGroup.status === 'awarded' ? 'success' :
                demandGroup.status === 'closed' ? 'neutral' :
                'info'
              }
              size="sm"
            >
              {demandGroup.status}
            </Pill>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {items.length} item{items.length === 1 ? '' : 's'} · {suppliers.length} supplier
              {suppliers.length === 1 ? '' : 's'}
            </span>
            {demandGroup.deadlineAt && (
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                Deadline: {new Date(demandGroup.deadlineAt).toLocaleDateString('en-GB')}
              </span>
            )}
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              Base currency: <strong>{demandGroup.baseCurrency}</strong>
            </span>
          </div>
          {demandGroup.notes && (
            <p style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 6, maxWidth: 720 }}>
              {demandGroup.notes}
            </p>
          )}
        </header>

        {demandGroup.sourceSalesOrderId && demandGroup.status === 'open' ? (
          <DemandGroupSourcingPanel
            demandGroupId={demandGroup.id}
            copy={t.pages.rfqDetail.sourcing}
            locale={locale}
            canCreateDrafts={permissions.includes('purchase_order.write')}
          />
        ) : null}

        {/* Matrix grid */}
        <ComparisonMatrixGrid matrix={matrix} />
      </section>
    </main>
  );
}
