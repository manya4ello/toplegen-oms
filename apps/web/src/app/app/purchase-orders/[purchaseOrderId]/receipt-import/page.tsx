import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { PurchaseOrderWorkspace } from '@/lib/domain';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { PurchaseOrderReceiptImportClient } from './receipt-import-client';

export default async function PurchaseOrderReceiptImportPage({
  params,
}: {
  params: Promise<{ purchaseOrderId: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { purchaseOrderId } = await params;
  const { locale } = await getServerLocale();
  let workspace: PurchaseOrderWorkspace;
  try {
    workspace = await apiFetch<PurchaseOrderWorkspace>(`/purchase-orders/${purchaseOrderId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const { user: { permissions } } = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });

  // Matches the confirm route: applying an import writes inventory movements.
  const permitted =
    permissions.includes('purchase_order.read') &&
    permissions.includes('purchase_order.write') &&
    permissions.includes('inventory.read') &&
    permissions.includes('inventory.write');
  if (!permitted) redirect(`/app/purchase-orders/${purchaseOrderId}`);

  return (
    <main className="page-bg min-h-screen px-4 py-6 text-slate-950 dark:text-slate-100 md:px-6 md:py-8">
      <section className="mx-auto grid max-w-7xl gap-5">
        <div>
          <Link
            href={`/app/purchase-orders/${purchaseOrderId}`}
            className="text-sm font-medium text-blue-700 underline-offset-4 hover:underline"
          >
            {locale === 'ru' ? '← К заказу' : locale === 'he' ? '← חזרה להזמנה' : '← Back to purchase order'}
          </Link>
        </div>
        <PurchaseOrderReceiptImportClient
          purchaseOrderId={purchaseOrderId}
          purchaseOrderNo={workspace.purchaseOrder.poNo}
          supplierName={workspace.purchaseOrder.supplierCompanyName}
          canLinkSalesOrder={permissions.includes('sales_order.read')}
          locale={locale}
        />
      </section>
    </main>
  );
}
