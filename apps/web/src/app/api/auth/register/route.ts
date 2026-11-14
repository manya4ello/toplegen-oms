import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { clientIpHeaders } from '@/lib/client-ip';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';

/** Derive the apex domain from the request host (toplegen.com or
 *  acme.toplegen.com → toplegen.com). Returns null on localhost. */
function deriveBaseDomain(host: string): string | null {
  const hostname = host.split(':')[0] ?? host;
  if (!hostname || hostname === 'localhost') return null;
  const parts = hostname.split('.');
  if (parts.length < 2) return null;
  if (parts[parts.length - 1] === 'localhost') return null;
  return parts.length === 2 ? hostname : parts.slice(1).join('.');
}

interface RegisterPayload {
  companyName?: string;
  country?: string;
  locale?: string;
  defaultCurrency?: string;
  adminDisplayName?: string;
  email?: string;
  password?: string;
  slug?: string;
  captchaToken?: string;
}

export async function POST(request: Request) {
  if (isSingleCompanyWebDeployment()) {
    return NextResponse.json(
      { message: 'Public registration is unavailable for this deployment.' },
      { status: 404 },
    );
  }
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const body = (await request.json()) as RegisterPayload;
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';

  try {
    const result = await apiFetch<{ claimCode: string; user: { displayName: string }; tenantSlug: string }>(
      '/auth/register',
      {
        method: 'POST',
        headers: identityHeaders,
        redirect: 'error',
        body: JSON.stringify({
          companyName: body.companyName ?? '',
          country: body.country ?? 'IL',
          locale: body.locale ?? 'en',
          defaultCurrency: body.defaultCurrency ?? 'USD',
          adminDisplayName: body.adminDisplayName ?? '',
          email: body.email ?? '',
          password: body.password ?? '',
          ...(body.slug ? { slug: body.slug } : {}),
          ...(body.captchaToken ? { captchaToken: body.captchaToken } : {}),
        }),
      },
    );

    // Build redirect URL — route through /api/session/claim on the tenant
    // subdomain so the cookie is scoped to that subdomain only (no wildcard domain).
    // The URL carries a single-use, 60-second exchange code (NOT the JWT) so
    // even if it leaks via referrer/history/proxy logs, it cannot be replayed.
    const baseDomain = process.env.APP_BASE_DOMAIN ?? deriveBaseDomain(host);
    const protocol =
      request.headers.get('x-forwarded-proto')
      ?? (process.env.NODE_ENV === 'production' ? 'https' : 'http');

    let redirectUrl: string;
    if (result.tenantSlug && baseDomain) {
      const tenantOrigin = `${protocol}://${result.tenantSlug}.${baseDomain}`;
      const claimUrl = new URL('/api/session/claim', tenantOrigin);
      claimUrl.searchParams.set('code', result.claimCode);
      redirectUrl = claimUrl.toString();
    } else {
      // Fallback: local redirect (dev or missing slug)
      redirectUrl = `/api/session/claim?code=${encodeURIComponent(result.claimCode)}`;
    }

    return NextResponse.json({ user: result.user, redirectUrl });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      { message: 'Unable to create account' },
      { status: 500 },
    );
  }
}
