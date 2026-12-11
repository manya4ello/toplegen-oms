import { SupplierScheduleDetails } from '@/components/supplier-price-schedule';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type {
  CompanyListItem,
  ProductWorkspace,
  ReferenceBootstrap,
} from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { ProductUpsertForm } from '../product-upsert-form';
import { SupplierLinkUpsertForm } from './supplier-link-upsert-form';

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { productId } = await params;
  const { t, locale } = await getServerLocale();
  const stock = locale === 'ru'
    ? {title:'Складские остатки',onHand:'На складе',reserved:'Зарезервировано',available:'Доступно',quarantine:'Карантин',unavailable:'Нет данных',serial:'Серийный номер',batch:'Партия',orders:'Открытые заказы поставщикам'}
    : locale === 'he'
    ? {title:'יתרות מלאי',onHand:'במלאי',reserved:'שמור',available:'זמין',quarantine:'בהסגר',unavailable:'אין נתונים',serial:'מספר סידורי',batch:'אצווה',orders:'הזמנות רכש פתוחות'}
    : {title:'Stock balances',onHand:'On hand',reserved:'Reserved',available:'Available',quarantine:'Quarantine',unavailable:'Unavailable',serial:'Serial number',batch:'Batch',orders:'Open purchase orders'};

  let workspace: ProductWorkspace;
  try {
    workspace = await apiFetch<ProductWorkspace>(`/products/${productId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const [referenceData, companies] = await Promise.all([
    apiFetch<ReferenceBootstrap>('/reference-data/bootstrap', {
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => null),
    apiFetch<{ items: CompanyListItem[] }>('/companies', {
      headers: { Authorization: `Bearer ${token}` },
    }).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 403) return { items: [] };
      throw error;
    }),
  ]);

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
              Product workspace
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance">
                {workspace.product.defaultName}
              </h1>
              <span className={`rounded-full px-2.5 py-1 text-xs font-medium capitalize ${
                workspace.product.lifecycleStatus === 'verified' ? 'bg-green-100 text-green-800' :
                workspace.product.lifecycleStatus === 'active' ? 'bg-blue-100 text-blue-800' :
                workspace.product.lifecycleStatus === 'candidate' ? 'bg-amber-100 text-amber-800' :
                'bg-slate-100 text-slate-500'
              }`}>{workspace.product.lifecycleStatus}</span>
            </div>
            {workspace.product.manufacturerPartNumber && (
              <p className="font-mono text-sm text-slate-500">MPN: {workspace.product.manufacturerPartNumber}</p>
            )}
            <p className="max-w-2xl text-sm leading-6 text-slate-600">
              {workspace.product.description}
            </p>
            {/* Completeness meter */}
            <div className="flex items-center gap-3">
              <div className="h-2 w-32 rounded-full bg-slate-200">
                <div className="h-2 rounded-full bg-slate-950 transition-all" style={{ width: `${workspace.product.completenessScore}%` }} />
              </div>
              <span className="text-xs text-slate-400">{workspace.product.completenessScore}% complete</span>
            </div>
          </div>
          <div className="flex gap-2">
            <Link href="/app/products" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">
              Product list
            </Link>
            <Link href="/app" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">
              Workspace
            </Link>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                  Core identity
                </p>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  <p>Internal code: {workspace.product.internalCode}</p>
                  {workspace.product.manufacturerPartNumber && <p>MPN: <span className="font-mono">{workspace.product.manufacturerPartNumber}</span></p>}
                  <p>Brand: {workspace.product.brand}</p>
                  <p>Manufacturer: {workspace.product.manufacturer}</p>
                  <p>Category: {workspace.product.category}</p>
                  <p>Base UOM: {workspace.product.baseUom}</p>
                  {workspace.product.msrpPrice && (
                    <p className="mt-2 font-medium">MSRP: {workspace.product.msrpCurrencyCode} {workspace.product.msrpPrice}</p>
                  )}
                  {workspace.product.costPrice && (
                    <p className="text-xs text-slate-400">Cost: {workspace.product.costCurrencyCode} {workspace.product.costPrice}</p>
                  )}
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                  {stock.title}
                </p>
                {workspace.availability.onHand === null ? <p className="mt-4">{stock.unavailable}</p> : <div className="mt-4 grid gap-3">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-emerald-800">{stock.onHand}</p>
                    <p className="mt-1 text-xl font-semibold text-emerald-950">{workspace.availability.onHand}</p>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-amber-800">{stock.reserved}</p>
                    <p className="mt-1 text-xl font-semibold text-amber-950">{workspace.availability.reserved}</p>
                  </div>
                  <div className="rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-cyan-800">{stock.available}</p>
                    <p className="mt-1 text-xl font-semibold text-cyan-950">{workspace.availability.available}</p>
                  </div>
                  <p>{stock.quarantine} · {workspace.availability.quarantine ?? stock.unavailable}</p>
                </div>}
                {!!workspace.availability.identities?.length && <div className="mt-4 overflow-x-auto"><table className="w-full text-start text-sm">
                  <thead><tr>{[stock.serial,stock.batch,stock.onHand,stock.reserved,stock.available,stock.quarantine].map(label=><th scope="col" className="p-2 text-start" key={label}>{label}</th>)}</tr></thead>
                  <tbody>{workspace.availability.identities.map(row=><tr key={JSON.stringify([row.serialNumber,row.batchNumber])}>
                    {[row.serialNumber ?? '—',row.batchNumber ?? '—',row.onHand,row.reserved,row.available,row.quarantine].map((value,i)=><td key={i} className="p-2">{value}</td>)}
                  </tr>)}</tbody></table></div>}
              </div>
            </div>

            <div className="mt-8">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                Identifiers
              </p>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {workspace.product.identifiers.map((identifier) => (
                  <div key={`${identifier.type}-${identifier.value}`} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-4 text-sm text-slate-700">
                    <p className="font-medium text-slate-950">{identifier.value}</p>
                    <p className="mt-1 uppercase tracking-[0.16em] text-slate-500">{identifier.type}</p>
                    {identifier.companyScope ? <p className="mt-2">Scope: {identifier.companyScope}</p> : null}
                    {identifier.isPrimary ? <p className="mt-2 text-emerald-700">Primary identifier</p> : null}
                  </div>
                ))}
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <article className="rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900">
                Procurement signals
              </p>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                <p>Active RFQs: {workspace.procurementContext.activeRfqs}</p>
                <p>{stock.orders} · {workspace.procurementContext.openPurchaseOrders ?? stock.unavailable}</p>
                <p>Pending supplier offers: {workspace.procurementContext.pendingSupplierOffers}</p>
              </div>
            </article>
            <ProductUpsertForm
              product={workspace.product}
              references={referenceData}
              labels={t.pages.products.form}
            />
            <article className="rounded-lg border border-slate-200 bg-white p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                Packaging
              </p>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                {workspace.product.packaging.map((pack) => (
                  <div key={pack.packageName} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                    <p className="font-medium text-slate-950">{pack.packageName}</p>
                    <p>Unit qty: {pack.unitQty}</p>
                    <p>MOQ: {pack.minOrderQty}</p>
                    <p>Multiple: {pack.qtyMultiple}</p>
                  </div>
                ))}
              </div>
            </article>
          </aside>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
            Supplier product links
          </p>
          <div className="mt-4">
            <SupplierLinkUpsertForm
              productId={workspace.product.id}
              companies={companies.items.filter((company) =>
                company.roles.includes('supplier'),
              )}
            />
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {workspace.supplierLinks.map((link) => (
              <div key={`${link.supplierCompanyId}-${link.supplierProductCode}`} className="rounded-lg border border-slate-200 bg-slate-50 px-5 py-5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-lg font-semibold text-slate-950">{link.supplierCompanyName}</p>
                    <p className="text-sm text-slate-600">{link.supplierProductCode}</p>
                  </div>
                  {link.preferred ? (
                    <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-amber-950">
                      Preferred
                    </span>
                  ) : null}
                </div>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  <p>MOQ: {link.moq}</p>
                  <p>Multiple: {link.qtyMultiple}</p>
                  <p>Lead time: {link.leadTimeDays} days</p>
                  <p>Last known price: {link.lastKnownPrice}</p>
                  {link.priceSchedule && <SupplierScheduleDetails schedule={link.priceSchedule} currency={link.lastKnownPrice.split(' ')[0] ?? ''} />}
                </div>
                <SupplierLinkUpsertForm
                  productId={workspace.product.id}
                  companies={companies.items.filter((company) =>
                    company.roles.includes('supplier'),
                  )}
                  link={link}
                />
              </div>
            ))}
          </div>
        </section>
      </section>
    </main>
  );
}
