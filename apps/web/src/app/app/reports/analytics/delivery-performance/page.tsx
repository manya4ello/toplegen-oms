import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { qualityCopy, type Performance } from '@/lib/delivery-quality';
import { Error403 } from '@/components/error-page';
import { Button } from '@/components/button';

export default async function DeliveryPerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale(),
    c = qualityCopy[locale],
    params = await searchParams;
  const today = new Date().toISOString().slice(0, 10),
    from = params.from ?? today.slice(0, 7) + '-01',
    to = params.to ?? today;
  let data: Performance | null = null;
  let error = '';
  try {
    data = await apiFetch<Performance>('/reports/delivery-performance?' + new URLSearchParams({ from, to }), {
      headers: { Authorization: 'Bearer ' + token },
    });
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 403) return <Error403 permission="tasks.oversee" />;
    error = cause instanceof Error ? cause.message : c.unavailable;
  }
  const percent = (n: number | null) =>
    n === null
      ? '—'
      : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(n / 100);
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-5 text-text-1">
      <h1 className="text-2xl font-semibold">{c.metrics}</h1>
      <form className="flex flex-wrap items-end gap-3">
        {(
          [
            [c.from, 'from', from],
            [c.to, 'to', to],
          ] as const
        ).map(([name, key, value]) => (
          <label key={key} className="grid gap-1 text-sm">
            {name}
            <input
              className="rounded-input border border-border-2 bg-surface px-2 py-1"
              type="date"
              name={key}
              defaultValue={value}
              required
            />
          </label>
        ))}
        <Button type="submit">{c.show}</Button>
      </form>
      {error && (
        <p role="alert">
          {c.unavailable} · {error}
        </p>
      )}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3 rounded-card border border-border-1 bg-surface p-4 sm:grid-cols-4">
            {[
              [c.n, data.n],
              [c.on_time, data.p],
              [c.missed, data.f],
              [c.unknown, data.u],
              [c.coverage, percent(data.coveragePct)],
              [
                data.u ? c.range : 'OTIF',
                data.u ? percent(data.lowerPct) + ' – ' + percent(data.upperPct) : percent(data.otifPct),
              ],
            ].map(([term, value]) => (
              <div key={term}>
                <dt className="text-sm text-text-2">{term}</dt>
                <dd className="font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
          {data.rows.length ? (
            <table className="w-full text-start text-sm">
              <thead>
                <tr>
                  {[c.order, c.date, c.rev, c.metrics].map((t) => (
                    <th key={t} className="text-start">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} className="border-t border-border-1">
                    <td>
                      <Link className="text-accent underline" href={'/app/sales-orders/' + r.id}>
                        {r.orderNo}
                      </Link>
                    </td>
                    <td>{r.dueDate}</td>
                    <td>{r.revision}</td>
                    <td>
                      <details>
                        <summary className="cursor-pointer">{c[r.outcome]}</summary>
                        <ul>
                          {r.obligations.map((line) => (
                            <li key={line.id}>
                              {line.description} · {line.quantity} {line.uom}
                              <ul>
                                {r.proofs
                                  .filter(
                                    (p) =>
                                      p.orderLineId === line.id &&
                                      p.productId === line.productId &&
                                      p.uom === line.uom,
                                  )
                                  .map((p) => (
                                    <li key={p.shipmentId + p.source}>
                                      <Link
                                        className="text-accent underline"
                                        href={'/app/shipments/' + p.shipmentId}
                                      >
                                        {p.source}
                                      </Link>{' '}
                                      · {p.receivedOn} · {p.quantity} {p.uom}
                                    </li>
                                  ))}
                              </ul>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>{c.noOrders}</p>
          )}
          <details>
            <summary className="cursor-pointer">
              {c.unclassified} · {data.unclassified.length}
            </summary>
            <ul>
              {data.unclassified.map((row) => (
                <li key={row.id}>
                  <Link className="text-accent underline" href={'/app/sales-orders/' + row.id}>
                    {row.orderNo}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </main>
  );
}
