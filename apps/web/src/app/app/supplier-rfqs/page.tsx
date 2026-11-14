import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSessionToken } from '@/lib/session';

export const metadata = { title: 'Supplier RFQs | Toplegen' };

export default async function SupplierRfqsPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        <header className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Procurement</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em]">Запросы поставщикам</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
            Отправляйте запросы ценам поставщикам и отслеживайте ответы. Управление запросами ведётся в разделе Procurement.
          </p>
        </header>

        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="mb-6 text-sm text-slate-500">
            Создание и ведение запросов поставщикам находится на странице Procurement.
          </p>
          <Link
            href="/app/procurement"
            className="inline-flex items-center gap-1.5 rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            Перейти в Procurement
          </Link>
        </div>
      </section>
    </main>
  );
}
