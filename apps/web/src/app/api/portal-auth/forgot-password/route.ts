import { NextResponse } from 'next/server';
import { clientIpHeaders } from '@/lib/client-ip';
import { apiFetch, ApiError } from '@/lib/api';

export async function POST(request: Request) {
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const body = (await request.json()) as { email?: string };

  try {
    await apiFetch('/portal/auth/forgot-password', {
      method: 'POST',
      headers: identityHeaders,
      redirect: 'error',
      body: JSON.stringify({ email: body.email ?? '' }),
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }

    return NextResponse.json({ ok: true });
  }
}
