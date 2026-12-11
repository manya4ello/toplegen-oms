import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { InventoryMovementsWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { SavedViews } from '@/components/saved-views';
import { getServerLocale } from '@/lib/server-locale';
import { CreateMovementButton } from './create-movement-button';
import { InventoryMovementsTable } from './inventory-movements-table';
import { AllocateInventoryForm } from './allocate-inventory-form';
import { stockWriteAvailability } from './stock-write-availability';

export const metadata = { title: 'Inventory | Toplegen' };

export default async function InventoryMovementsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; sourceTrade?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t, locale } = await getServerLocale();
  const p = t.pages.inventory;

  // Fail closed: if the session cannot be read, the page still renders and
  // the controls that change stock stay shut rather than promising an action
  // that would come back a 403.
  let permissions: string[] = [];
  try {
    const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    permissions = me.user.permissions;
  } catch {
    // no permissions known — every write control renders blocked
  }

  const { q, sourceTrade } = await searchParams;
  const queryString = q ? `?q=${encodeURIComponent(q)}` : '';

  let workspace: InventoryMovementsWorkspace;

  try {
    workspace = await apiFetch<InventoryMovementsWorkspace>(
      `/inventory-movements/workspace${queryString}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <main className="min-w-0 min-h-screen px-3 py-6 sm:px-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto flex min-w-0 max-w-[1400px] flex-col gap-5">
        <header className="flex min-w-0 flex-col gap-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--text-3)' }}>
              {p.eyebrow}
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {p.heading}
            </h1>
            <p className="mt-1 max-w-2xl text-sm" style={{ color: 'var(--text-3)' }}>{p.subtitle}</p>
          </div>
          <div className="flex min-w-0 flex-wrap items-start gap-2">
            <AllocateInventoryForm
              balances={workspace.balances}
              labels={{
                action: p.allocationAction,
                heading: p.allocationHeading,
                description: p.allocationDescription,
                product: p.allocationProduct,
                salesOrder: p.allocationSalesOrder,
                salesOrderLine: p.allocationSalesOrderLine,
                quantity: p.allocationQuantity,
                selectProduct: p.allocationSelectProduct,
                selectOrder: p.allocationSelectOrder,
                selectLine: p.allocationSelectLine,
                submit: p.allocationSubmit,
                submitting: p.allocationSubmitting,
                noEligibleLine: p.allocationNoEligibleLine,
                blockedReason: p.stockWriteBlocked,
                serialNumber: p.serialNumber,
                batchNumber: p.batchNumber,
                identityHint: p.allocationIdentityHint,
                selectIdentity: p.allocationSelectIdentity,
                loadingOptions: p.allocationLoading,
                loadOptionsError: p.allocationLoadError,
                retry: p.allocationRetry,
                quantityError: p.allocationQuantityError,
                allocateError: p.allocationError,
                close: p.allocationClose,
              }}
              permissions={permissions}
            />
            <CreateMovementButton
              sourceTrade={sourceTrade}
              availability={stockWriteAvailability(permissions)}
              blockedReason={p.stockWriteBlocked}
              balances={workspace.balances}
              labels={p.createMovement}
              locale={locale}
            />
            <Link
              href="/app/shipments"
              className="inline-flex h-8 items-center rounded-md border px-3 text-[12.5px] font-medium"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-2)' }}
            >
              {p.openShipments}
            </Link>
          </div>
        </header>

        <SavedViews entityType="inventory-movements" basePath="/app/inventory-movements" />

        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
          {/* Stock balance sidebar */}
          <article
            className="min-w-0 rounded-lg p-5"
            style={{ background: 'var(--tone-info-bg)', border: '1px solid var(--tone-info-bd)' }}
          >
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--tone-info-fg)' }}>
              {p.stockBalance}
            </p>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>{p.currentPosition}</p>
            <div className="mt-3 grid gap-3">
              {workspace.balances.map((balance) => (
                <div
                  key={balance.productId}
                  className="rounded-md p-3"
                  style={{ background: 'var(--bg-surface)' }}
                >
                  <p className="break-words font-medium" style={{ color: 'var(--text-1)' }}>{balance.productName}</p>
                  <div className="mt-2 grid gap-1 text-[12px] md:grid-cols-2" style={{ color: 'var(--text-2)' }}>
                    <p className="tabular-nums">{p.onHand}: {balance.onHandQty}</p>
                    <p className="tabular-nums">{p.reserved}: {balance.reservedQty}</p>
                    <p className="tabular-nums">{p.available}: {balance.availableQty}</p>
                    <p className="tabular-nums">{p.inbound}: {balance.inboundQty}</p>
                    <p className="tabular-nums">{p.outbound}: {balance.outboundQty}</p>
                    <p className="tabular-nums">{p.quarantine}: {balance.quarantineQty}</p>
                  </div>
                  <p className="mt-1.5 text-[11px]" style={{ color: 'var(--text-3)' }}>
                    {p.lastMovement}: {new Date(balance.lastMovementAt).toLocaleString('en-GB')}
                  </p>
                </div>
              ))}
            </div>
          </article>

          <div className="min-w-0">
            <InventoryMovementsTable
              locale={locale}
              rows={workspace.movements}
              searchValue={q}
              empty={<span className="text-sm">{p.ledgerMovements}</span>}
              emptyFiltered={<span className="text-sm">{p.ledgerMovements}</span>}
              labels={{
                totalLabel: t.common.total,
                qty: p.qty,
                flow: `${p.from} → ${p.to}`,
                at: p.at,
                serialNumber: p.serialNumber,
                batchNumber: p.batchNumber,
                searchPlaceholder: p.searchPlaceholder,
                ledgerMovements: p.ledgerMovements,
              }}
            />
          </div>
        </div>
      </section>
    </main>
  );
}
