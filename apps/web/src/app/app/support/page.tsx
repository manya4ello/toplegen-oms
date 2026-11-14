import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { SavedViews } from '@/components/saved-views';
import { CreateTicketButton } from './create-ticket-button';
import { SupportTable, type TicketItem } from './support-table';
import { getServerLocale } from '@/lib/server-locale';

export const metadata = { title: 'Support | Toplegen' };

export default async function SupportPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { t, locale } = await getServerLocale();
  const copy = t.pages.support;

  const data = await apiFetch<{ items: TicketItem[] }>('/support/tickets', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const tickets = data.items ?? [];

  const unreadTotal = tickets.filter((t) => t.hasUnread).length;

  return (
    <main className="min-h-screen px-6 py-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto flex max-w-[1400px] flex-col gap-5">
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--text-3)' }}>
              {copy.eyebrow}
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {copy.heading}
            </h1>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
              {copy.ticketCount.replace('{count}', String(tickets.length))}
              {unreadTotal > 0 && (
                <span
                  className="ms-2 rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }}
                >
                  {copy.unreadCount.replace('{count}', String(unreadTotal))}
                </span>
              )}
            </p>
          </div>
        </header>

        <SavedViews entityType="support" basePath="/app/support" />

        <SupportTable
          rows={tickets}
          labels={copy}
          locale={locale}
          primaryAction={<CreateTicketButton labels={copy} />}
          empty={
            /* BUG-195: filing a ticket was the only thing this screen offered
               a user who had arrived here looking for an answer. */
            <span className="text-sm">
              {copy.emptyBefore}
              <Link href="/app/help/manual" className="font-medium" style={{ color: 'var(--accent)' }}>
                {copy.emptyLink}
              </Link>
              {copy.emptyAfter}
            </span>
          }
          emptyFiltered={<span className="text-sm">{copy.emptyFiltered}</span>}
        />
      </section>
    </main>
  );
}
