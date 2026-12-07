import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { InventoryMovementWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { QualitySourceTasks } from '@/components/quality-source-tasks';
import { MOVEMENT_TYPE_LABEL } from '@/lib/labels';
import { getServerLocale } from '@/lib/server-locale';
import { warehouseReturnCopy, quarantineMovementDecisions } from '@/lib/warehouse-return-copy';
import { QuarantineDisposition } from './quarantine-disposition';

export default async function InventoryMovementDetailPage({
  params,
}: {
  params: Promise<{ movementId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { movementId } = await params;

  let workspace: InventoryMovementWorkspace;

  try {
    workspace = await apiFetch<InventoryMovementWorkspace>(
      `/inventory-movements/${movementId}/workspace`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const { locale } = await getServerLocale();
  const copy = warehouseReturnCopy[locale];
  const decision = quarantineMovementDecisions[workspace.movement.movementType];
  let warehouseActor: string | null = null;
  if (workspace.quarantineDisposition) {
    const me = await apiFetch<{ user: { id: string; tenantId: string; permissions: string[] } }>('/auth/me',
      { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    if (me?.user.id && me.user.tenantId && ['inventory.read', 'inventory.write', 'inventory.dispose_quarantine']
      .every(permission => me.user.permissions.includes(permission))) {
      warehouseActor = me.user.tenantId + ':' + me.user.id;
    }
  }
  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
              Finance · Inventory
            </p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance">
              {workspace.movement.movementNo}
            </h1>
            <p className="max-w-2xl text-sm leading-6 text-slate-600">
              {workspace.movement.productName} | {workspace.movement.inventoryEffect}
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/app/inventory-movements" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">
              Ledger
            </Link>
            {workspace.linkedShipment ? (
              <Link href={`/app/shipments/${workspace.linkedShipment.id}`} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">
                Open shipment
              </Link>
            ) : null}
          </div>
        </header>

        {workspace.quarantineDisposition && <QuarantineDisposition key={movementId + ':' + warehouseActor}
          movement={workspace.movement} disposition={workspace.quarantineDisposition} actorScope={warehouseActor} locale={locale} />}
        <section className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Movement payload</p>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  <p>Type: {decision ? copy[decision] : MOVEMENT_TYPE_LABEL[workspace.movement.movementType] ?? workspace.movement.movementType}</p>
                  <p>Qty: {workspace.movement.quantity} {workspace.movement.uom}</p>
                  <p>From: {workspace.movement.fromBucket ?? '—'}</p>
                  <p>To: {workspace.movement.toBucket ?? '—'}</p>
                  <p>Recorded at: {new Date(workspace.movement.effectiveAt).toLocaleString('en-GB')}</p>
                  <p>Actor: {workspace.movement.actor}</p>
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Reference</p>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  {workspace.movement.sourceMovementId
                    ? <Link className="text-accent underline" prefetch={false} href={'/app/inventory-movements/' + encodeURIComponent(workspace.movement.sourceMovementId)}>
                      {copy.original} · <bdi>{workspace.movement.referenceLabel}</bdi>
                    </Link>
                    : <p>{workspace.movement.referenceLabel}</p>}
                  <p>{workspace.movement.note}</p>
                </div>
                <div className="mt-4 rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-4 text-sm leading-6 text-cyan-950">
                  {workspace.movement.inventoryEffect}
                </div>
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <article className="rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900">Current product balance</p>
              <div className="mt-4 grid gap-2 text-sm text-slate-700">
                <p>On hand: {workspace.productBalance.onHandQty}</p>
                <p>Reserved: {workspace.productBalance.reservedQty}</p>
                <p>Available: {workspace.productBalance.availableQty}</p>
                <p>Inbound: {workspace.productBalance.inboundQty}</p>
              </div>
            </article>

            <article className="rounded-lg border border-slate-200 bg-white p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Linked objects</p>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                {workspace.linkedSalesOrder ? <p>Sales order: {workspace.linkedSalesOrder.orderNo} | {workspace.linkedSalesOrder.status}</p> : null}
                {workspace.linkedPurchaseOrder ? <p>Purchase order: {workspace.linkedPurchaseOrder.poNo} | {workspace.linkedPurchaseOrder.status}</p> : null}
                {workspace.linkedShipment ? <p>Shipment: {workspace.linkedShipment.shipmentNo} | {workspace.linkedShipment.status}</p> : null}
                {!workspace.linkedSalesOrder && !workspace.linkedPurchaseOrder && !workspace.linkedShipment ? <p>No operational object linked.</p> : null}
              </div>
            </article>

            <article className="rounded-lg border border-slate-200 bg-white p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Timeline</p>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                {workspace.timeline.map((item) => (
                  <div key={`${item.at}-${item.label}`} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                    <p className="font-medium text-slate-950">{item.label}</p>
                    <p>{item.actor}</p>
                    <p>{new Date(item.at).toLocaleString('en-GB')}</p>
                  </div>
                ))}
              </div>
            </article>
          </aside>
        </section>
        <QualitySourceTasks kind="inventory_movement" reference={movementId} />
      </section>
    </main>
  );
}
