import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { AuthorizationCard } from './authorization-card';
import { AuthorizationError } from './authorization-error';

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function describesReceiver(value: unknown, redirectUri: string | undefined): value is {
  clientName: string; clientVerified: false; redirectHost: string; redirectLoopback: boolean;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !redirectUri) return false;
  const description = value as Record<string, unknown>;
  try {
    const receiver = new URL(redirectUri);
    const loopback = receiver.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(receiver.hostname);
    return typeof description.clientName === 'string' && description.clientName.trim().length > 0
      && description.clientVerified === false && !!receiver.host
      && description.redirectHost === receiver.host && description.redirectLoopback === loopback;
  } catch { return false; }
}

export default async function OAuthAuthorizePage({ searchParams }: PageProps) {
  const raw = await searchParams;
  const query = new URLSearchParams();
  const request: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const scalar = Array.isArray(value) ? value[0] : value;
    if (scalar) { query.set(key, scalar); request[key] = scalar; }
  }
  const returnTo = `/oauth/authorize?${query.toString()}`;
  const token = await getSessionToken();
  if (!token) redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);

  try {
    const headers = { Authorization: `Bearer ${token}` };
    const [authorization, identity] = await Promise.all([
      apiFetch<unknown>(`/oauth/authorize/request?${query.toString()}`, { headers }),
      apiFetch<{ user: { displayName: string; login: string } }>('/auth/me', { headers }),
    ]);
    if (!describesReceiver(authorization, request.redirect_uri)) return <AuthorizationError />;
    return (
      <AuthorizationCard
        request={request}
        clientName={authorization.clientName}
        redirectHost={authorization.redirectHost}
        redirectLoopback={authorization.redirectLoopback}
        userName={identity.user.displayName || identity.user.login}
      />
    );
  } catch {
    return <AuthorizationError />;
  }
}
