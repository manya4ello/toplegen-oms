import { NextResponse } from 'next/server';
import { clientIpHeaders } from '@/lib/client-ip';
import { apiFetch, ApiError } from '@/lib/api';

export async function POST(request: Request) {
  const identityHeaders = clientIpHeaders(request);
  if (!identityHeaders) {
    return NextResponse.json({ message: 'Verified client identity required' }, { status: 403 });
  }
  const body = (await request.json()) as { email?: string; captchaToken?: string };

  try {
    await apiFetch('/auth/forgot-password', {
      method: 'POST',
      headers: identityHeaders,
      redirect: 'error',
      body: JSON.stringify({
        email: body.email ?? '',
        ...(body.captchaToken ? { captchaToken: body.captchaToken } : {}),
      }),
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ApiError) {
      const status = error.status >= 500 ? 503 : error.status;
      return NextResponse.json(
        {
          message:
            status === 503
              ? 'Password recovery is temporarily unavailable'
              : error.message,
        },
        { status },
      );
    }

    return NextResponse.json(
      { message: 'Password recovery is temporarily unavailable' },
      { status: 503 },
    );
  }
}
