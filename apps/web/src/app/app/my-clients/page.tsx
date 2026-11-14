import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { DealerClientsWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';

export default async function MyClientsPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let workspace: DealerClientsWorkspace = { clients: [] };

  try {
    workspace = await apiFetch<DealerClientsWorkspace>(
      '/sales-orders/my-clients',
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
  } catch {
    workspace = { clients: [] };
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
              Portal · My Clients
            </p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">
              My Clients
            </h1>
            <p className="max-w-2xl text-sm leading-6 text-slate-600">
              End customers associated with your orders.
            </p>
          </div>
          <div>
            <Link
              href="/app/sales-orders"
              className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
            >
              All orders
            </Link>
          </div>
        </header>

        {workspace.clients.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white/60 px-8 py-12 text-center text-slate-500">
            No client orders found. Add end customer name to orders to see them here.
          </div>
        ) : (
          <div className="grid gap-4">
            {workspace.clients.map((client) => (
              <article
                key={client.endCustomerName}
                className="overflow-hidden rounded-lg border border-slate-200 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]"
              >
                <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-950">
                      {client.endCustomerName}
                    </h2>
                    <p className="mt-1 text-sm text-slate-500">
                      {client.ordersCount} order{client.ordersCount !== 1 ? 's' : ''} · Last order: {client.lastOrderDate}
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-2">
                  {client.orders.map((order) => (
                    <Link
                      key={order.orderNo}
                      href={`/app/sales-orders`}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 transition hover:border-slate-950 hover:bg-white"
                    >
                      <span className="font-medium text-slate-950">{order.orderNo}</span>
                      <span className="rounded-full bg-slate-100 px-3 py-1 text-xs uppercase tracking-[0.14em] text-slate-600">
                        {order.status}
                      </span>
                      <span>{order.totalAmount}</span>
                    </Link>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
