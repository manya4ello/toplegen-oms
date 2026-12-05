import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { TicketThread } from './ticket-thread';
import { QualitySourceTasks } from '@/components/quality-source-tasks';

export const metadata = { title: 'Ticket | Toplegen' };

interface Ticket {
  id: string;
  ticketNo: string;
  subject: string;
  description: string | null;
  priority: string;
  status: string;
  category: string;
  assignedToName: string | null;
  createdAt: string;
  messages: Array<{
    id: string;
    authorName: string;
    authorRole: string;
    body: string;
    createdAt: string;
  }>;
}

const STATUS_COLORS: Record<string, string> = {
  new: 'bg-blue-100 text-blue-800',
  in_progress: 'bg-amber-100 text-amber-800',
  waiting_for_customer: 'bg-purple-100 text-purple-800',
  resolved: 'bg-green-100 text-green-800',
  closed: 'bg-slate-100 text-slate-500',
  reopened: 'bg-rose-100 text-rose-800',
};

export default async function TicketDetailPage({ params }: { params: Promise<{ ticketId: string }> }) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { ticketId } = await params;
  let data: { ticket: Ticket };
  try {
    data = await apiFetch<{ ticket: Ticket }>(`/support/tickets/${ticketId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  // Mark ticket as read (fire-and-forget)
  void apiFetch(`/support/tickets/${ticketId}/read`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {});

  const t = data.ticket;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">
        <header className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <Link href="/app/support" className="mb-3 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-700">
            ← All tickets
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-slate-400">{t.ticketNo}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_COLORS[t.status] ?? 'bg-slate-100'}`}>
              {t.status.replace(/_/g, ' ')}
            </span>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{t.category}</span>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{t.priority}</span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold">{t.subject}</h1>
          <div className="mt-2 flex gap-4 text-xs text-slate-400">
            <span>Created {new Date(t.createdAt).toLocaleDateString('en-GB')}</span>
            {t.assignedToName && <span>Assigned to {t.assignedToName}</span>}
          </div>
        </header>

        <TicketThread ticketId={t.id} messages={t.messages} />
        <QualitySourceTasks kind="support_ticket" reference={t.id} />
      </section>
    </main>
  );
}
