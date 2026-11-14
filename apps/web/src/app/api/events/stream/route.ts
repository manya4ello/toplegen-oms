import { cookies } from 'next/headers';
import { getServerApiUrl } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

const API_BASE_URL = getServerApiUrl();

export const dynamic = 'force-dynamic';

export async function GET() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return new Response('Unauthorized', { status: 401 });
  }

  const upstream = await fetch(`${API_BASE_URL}/events/stream`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
    cache: 'no-store',
  }).catch(() => null);

  if (!upstream || !upstream.ok || !upstream.body) {
    return new Response('SSE unavailable', { status: 503 });
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
