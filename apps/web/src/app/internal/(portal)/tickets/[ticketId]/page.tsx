// FEAT-093 — legacy detail route. Brief 6 moves the ticket view inline into
// /internal/tickets?selected=:id, so this URL just redirects to the new
// layout. Kept so existing email links / bookmarks keep working.

import { redirect } from 'next/navigation';

export default async function InternalTicketDetailPage({
  params,
}: {
  params: Promise<{ ticketId: string }>;
}) {
  const { ticketId } = await params;
  redirect(`/internal/tickets?selected=${encodeURIComponent(ticketId)}`);
}
