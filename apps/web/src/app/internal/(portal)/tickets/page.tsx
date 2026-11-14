// FEAT-093 — internal Tickets — 2-pane layout (Brief 6).
// Server component: fetches the filtered ticket list and (when ?selected= is
// present) the selected ticket detail + staff roster for the assignee picker.
// Client components handle interactions: list selection (URL), composer,
// properties rail.

import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { TicketListPanel } from './ticket-list-panel';
import { TicketThread } from './ticket-thread';
import { TicketPropertiesRail } from './ticket-properties-rail';
import type { TicketDetail, TicketListItem, StaffOption } from './ticket-types';

export async function generateMetadata() {
  return { title: 'Tickets | Toplegen Internal' };
}

interface PageProps {
  searchParams: Promise<{
    selected?: string;
    status?: string;
    priority?: string;
    category?: string;
    assignedToId?: string;
    mine?: string;
    q?: string;
  }>;
}

export default async function InternalTicketsPage({ searchParams }: PageProps) {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const sp = await searchParams;

  const authHeader = { Authorization: `Bearer ${token}` };

  // Resolve `mine` → assignedToId from JWT payload (no extra API call).
  // Internal JWT is 2-part `<base64url-payload>.<signature>` — payload is
  // at index 0, not 1 (which is the signature).
  let actorId: string | null = null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as { sub?: string; id?: string };
    actorId = payload.sub ?? payload.id ?? null;
  } catch { /* ignore */ }

  const apiParams = new URLSearchParams();
  if (sp.status) apiParams.set('status', sp.status);
  if (sp.priority) apiParams.set('priority', sp.priority);
  if (sp.category) apiParams.set('category', sp.category);
  if (sp.assignedToId) apiParams.set('assignedToId', sp.assignedToId);
  if (sp.mine === '1' && actorId) apiParams.set('assignedToId', actorId);

  const data = await apiFetch<{ items: TicketListItem[] }>(
    `/admin/tickets${apiParams.toString() ? `?${apiParams.toString()}` : ''}`,
    { headers: authHeader, cache: 'no-store' },
  );
  const tickets = data.items ?? [];

  const selectedId = sp.selected ?? null;

  // If user selected a ticket, fetch the detail in parallel with staff list.
  let selectedTicket: TicketDetail | null = null;
  let staff: StaffOption[] = [];

  if (selectedId) {
    const [tDetail, staffList] = await Promise.all([
      apiFetch<{ ticket: TicketDetail }>(`/admin/tickets/${selectedId}`, {
        headers: authHeader,
        cache: 'no-store',
      }).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }),
      apiFetch<{ items: StaffOption[] }>('/admin/staff', {
        headers: authHeader,
        cache: 'no-store',
      }),
    ]);
    selectedTicket = tDetail?.ticket ?? null;
    staff = staffList?.items ?? [];
  }

  return (
    <div className="flex h-full min-h-0">
      <TicketListPanel
        tickets={tickets}
        selectedId={selectedId}
        totalCount={tickets.length}
      />

      <main className="flex min-h-0 flex-1 flex-col" style={{ background: 'var(--bg-canvas)' }}>
        {selectedTicket ? (
          <TicketHeader ticket={selectedTicket} />
        ) : (
          <EmptySelection />
        )}
        {selectedTicket && <TicketThread ticket={selectedTicket} />}
      </main>

      {selectedTicket && (
        <TicketPropertiesRail ticket={selectedTicket} staff={staff} />
      )}
    </div>
  );
}

function TicketHeader({ ticket }: { ticket: TicketDetail }) {
  return (
    <header
      className="shrink-0 px-6 py-3"
      style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-1)' }}
    >
      <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-3)' }}>
        <span className="font-mono">{ticket.ticketNo}</span>
        <span aria-hidden>·</span>
        <span className="capitalize">{ticket.category}</span>
      </div>
      <h1
        className="mt-0.5 truncate text-[18px] font-semibold"
        style={{ color: 'var(--text-1)', letterSpacing: '-0.01em' }}
      >
        {ticket.subject}
      </h1>
    </header>
  );
}

function EmptySelection() {
  return (
    <div className="flex flex-1 items-center justify-center px-6 py-10 text-center">
      <div>
        <div
          className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full"
          style={{ background: 'var(--bg-surface-2)', color: 'var(--text-3)' }}
          aria-hidden
        >
          <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <p className="text-sm font-medium" style={{ color: 'var(--text-1)' }}>
          Select a ticket
        </p>
        <p className="mt-1 text-[12.5px]" style={{ color: 'var(--text-3)' }}>
          Pick one from the list to view the conversation.
        </p>
      </div>
    </div>
  );
}
